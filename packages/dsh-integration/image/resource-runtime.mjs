import { join } from "node:path";
import * as McpClient from "@deepseek-ai/dsh-mcp-client";
import { FileSystemSkillProvider } from "@deepseek-ai/dsh-skill-filesystem";
import { shouldCheckGatewayDefault, synchronizeGatewayDefault } from "./gateway-default.mjs";
import { installSkill } from "./managed.mjs";
import { enterpriseId, registerModel } from "./model-runtime.mjs";
import { applyPresetModels } from "./preset-model.mjs";

function mcpConfig(row, origin, credential) {
  return {
    serverName: "ent_" + row.id.replaceAll("-", "").slice(0, 27),
    transport: "streamable-http", url: new URL("/api/runtime/mcp/" + row.id, origin).href,
    headers: { Authorization: "Bearer " + credential }, startupTimeoutMs: 7000, failOnStartupError: true,
  };
}

function signature(row) { return JSON.stringify(row); }

/** Owns the DSH registrations for the authorized inventory in one Web process. */
export function createResourceRuntime(ctx, { root, origin, credential }) {
  const models = new Map(), skills = new Map(), remotes = new Map(), agents = new Map();
  const selections = new Map();
  let lastFailures = new Set();
  let failures = new Set();
  applyPresetModels(ctx, selections);
  let invalidateSkills;
  ctx.skills.registerProvider((control) => {
    invalidateSkills = control.invalidate;
    return new FileSystemSkillProvider(ctx, control, {
      providerName: "mothership", includeDefaultRoots: false, customSkillDirs: [join(root, "skills")], watch: false,
    });
  });

  function report(kind, id) {
    const key = kind + ":" + id;
    if (!lastFailures.has(key)) ctx.logger.warn("Mothership could not sync %s %s; will retry", kind, id);
    failures.add(key);
  }

  function additions(active, desired, kind, mount) {
    return Promise.all(desired.map(async (row) => {
      const next = signature(row);
      if (active.get(row.id)?.signature === next) return true;
      try {
        await remove(active, row.id);
        active.set(row.id, { signature: next, ...await mount(row) });
        return true;
      } catch {
        report(kind, row.id);
        return false;
      }
    }));
  }

  async function remove(active, id) {
    const previous = active.get(id);
    if (!previous) return;
    await previous.dispose();
    active.delete(id);
  }

  function withdrawals(active, desired, kind) {
    const keep = new Set(desired.map(({ id }) => id));
    return Promise.all([...active.keys()].filter((id) => !keep.has(id)).map(async (id) => {
      try { await remove(active, id); return true; }
      catch { report(kind, id); return false; }
    }));
  }

  async function mountRemote(row) {
    const handle = ctx.plugin({ ...McpClient, reusable: true }, mcpConfig(row, origin, credential));
    try {
      await handle.await();
      if (McpClient.connectionStatusOf(handle)?.current().state !== "connected") throw new Error("MCP not ready");
      return { dispose: () => handle.dispose() };
    } catch (error) {
      await handle.dispose();
      throw error;
    }
  }

  async function mountAgent(row) {
    const id = enterpriseId(row.id);
    const model = models.get(row.definition.model);
    if (!model) throw new Error("Agent model not ready");
    const refs = row.definition.skills.map((skill) => skills.get(skill)?.name);
    if (refs.some((name) => !name)) throw new Error("Agent Skill not ready");
    if (row.globalMcp.some((remote) => !remotes.has(remote))) throw new Error("Agent MCP not ready");
    const config = {
      id, name: row.name + " · v" + row.number + (row.current ? "" : "（历史版本）"),
      description: row.definition.description, order: row.current ? 20 : 40,
      plugins: [
        { name: "/opt/mothership/persona.mjs", config: {
          text: row.definition.instructions + (refs.length ? "\n\n本 Agent 配置的 Skill：" + refs.join("、") : ""),
        } },
        { name: "@deepseek-ai/dsh-tool-skill" },
        { name: "@deepseek-ai/dsh-tool-fs" },
        ...row.localMcp.map((remote) => ({
          id: "enterprise-mcp-" + remote.id, name: "@deepseek-ai/dsh-mcp-client", config: mcpConfig(remote, origin, credential),
        })),
      ],
    };
    const dispose = await ctx.agentPresets.register(config);
    try {
      const resolved = await ctx.agentPresets.resolve(id);
      if (resolved.broken !== undefined) throw new Error("Agent composition not ready");
      selections.set(id, model.selection);
      return { dispose: async () => { selections.delete(id); await dispose(); } };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  return {
    /** Withdraws stale entries, then installs dependencies before dependent Agent versions. */
    async apply(snapshot) {
      failures = new Set();
      const global = new Set(snapshot.mcp.map(({ id }) => id));
      const result = await withdrawals(agents, snapshot.agents, "agent");
      result.push(...(await Promise.all([
        withdrawals(models, snapshot.models, "model"),
        withdrawals(skills, snapshot.skills, "skill"),
        withdrawals(remotes, snapshot.mcp, "MCP"),
      ])).flat());
      const ready = await Promise.all([
        additions(models, snapshot.models, "model", (row) => ({
          selection: { provider: enterpriseId(row.id), model: row.key }, dispose: registerModel(ctx, row, origin, credential),
        })),
        additions(skills, snapshot.skills, "skill", async (row) => {
          const installed = await installSkill(root, row);
          invalidateSkills();
          return { name: installed.name, dispose: async () => { await installed.dispose(); invalidateSkills(); } };
        }),
        additions(remotes, snapshot.mcp, "MCP", mountRemote),
      ]);
      try {
        const selected = ctx.agentDefaultModel.currentSelection();
        const candidate = models.get(snapshot.defaultModel)?.selection;
        if (shouldCheckGatewayDefault(selected, candidate)) {
          const advertised = await ctx.llm.listModels(selected.provider).catch(() => []);
          await synchronizeGatewayDefault(ctx.settings, selected, advertised.some(({ id }) => id === selected.model), candidate);
        }
      } catch {
        report("gateway default", snapshot.defaultModel ?? "stock");
        result.push(false);
      }
      result.push(...ready.flat());
      const wanted = [];
      for (const row of snapshot.agents) {
        const globalMcp = row.mcp.filter(({ id }) => global.has(id)).map(({ id }) => id);
        if (!models.has(row.definition.model) || row.definition.skills.some((id) => !skills.has(id)) ||
          globalMcp.some((id) => !remotes.has(id))) {
          result.push(false);
          continue;
        }
        wanted.push({ ...row, globalMcp, localMcp: row.mcp.filter(({ id }) => !global.has(id)) });
      }
      result.push(...await withdrawals(agents, wanted, "agent"));
      result.push(...await additions(agents, wanted, "agent", mountAgent));
      lastFailures = failures;
      return result.every(Boolean);
    },
    /** Removes runtime registrations during plugin disposal. */
    async dispose() {
      for (const [active, kind] of [[agents, "agent"], [remotes, "MCP"], [models, "model"], [skills, "skill"]]) {
        await withdrawals(active, [], kind);
      }
    },
  };
}
