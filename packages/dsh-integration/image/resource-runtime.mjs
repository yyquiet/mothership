import { defineTool } from "@deepseek-ai/dsh-tools";
import { registerPluginCheck, registerSubmissionTools } from "./plugin-check.mjs";
import { createScope } from "@deepseek-ai/dsh-scope";
import { shouldCheckGatewayDefault, synchronizeGatewayDefault } from "./gateway-default.mjs";
import { installSkill } from "./managed.mjs";
import { enterpriseId, registerModel } from "./model-runtime.mjs";
import { mountScopedMcp, mountScopedSkills, setAgentResources } from "./scoped-resources.mjs";
import { fileURLToPath } from "node:url";

const managedPreset = /^enterprise-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function remove(active, id) {
  const previous = active.get(id);
  if (!previous) return;
  await previous.dispose();
  active.delete(id);
}

/** Owns the DSH registrations for the authorized inventory in one Web process. */
export function createResourceRuntime(ctx, { root, origin, credentials }) {
  const models = new Map(), skills = new Map(), agents = new Map(), ordinary = new Map();
  const readToken = async () => (await credentials.read()).token;
  let lastFailures = new Set();
  let failures = new Set();

  function report(kind, id) {
    const key = kind + ":" + id;
    if (!lastFailures.has(key) && !failures.has(key)) ctx.logger.warn("Mothership could not sync %s %s; will retry", kind, id);
    failures.add(key);
  }

  function additions(active, desired, kind, mount) {
    return Promise.all(desired.map(async (row) => {
      const next = JSON.stringify(row);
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

  function withdrawals(active, desired, kind) {
    const keep = new Set(desired.map(({ id }) => id));
    return Promise.all([...active.keys()].filter((id) => !keep.has(id)).map(async (id) => {
      try { await remove(active, id); return true; }
      catch { report(kind, id); return false; }
    }));
  }

  async function mountAgent(row) {
    const id = enterpriseId(row.id);
    const config = {
      id, name: row.name + " · v" + row.number + (row.current ? "" : "（历史版本）"),
      description: row.definition.description, order: row.current ? 20 : 40,
      plugins: [
        { name: fileURLToPath(new URL("./persona.mjs", import.meta.url)), config: { text: row.definition.instructions } },
        { name: "@deepseek-ai/dsh-skill-filesystem" },
        { name: "@deepseek-ai/dsh-tool-skill" },
        { name: "@deepseek-ai/dsh-tool-fs" },
        { name: "@deepseek-ai/dsh-tool-bash" },
        { name: fileURLToPath(new URL("./scoped-resources.mjs", import.meta.url)), config: { agentVersionId: row.id } },
      ],
    };
    const dispose = await ctx.agentPresets.register(config);
    try {
      const resolved = await ctx.agentPresets.resolve(id);
      if (resolved.broken !== undefined) throw new Error("Agent composition not ready");
      return { dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  async function withdrawAgents(desired) {
    const keep = new Set(desired.map(({ id }) => id));
    return Promise.all([...agents.keys()].filter((id) => !keep.has(id)).map(async (id) => {
      try {
        await setAgentResources(ctx, id, undefined);
        await remove(agents, id);
        return true;
      }
      catch { report("agent resources", id); return false; }
    }));
  }

  function ordinaryGeneration(lease, presetId, submission) {
    const scope = createScope(ctx, lease.key);
    const remotes = new Map();
    const creator = presetId === "cordis";
    const guideParents = creator ? [fileURLToPath(new URL("./skills", import.meta.url))] : [];
    if (creator) {
      registerPluginCheck(scope.ctx, defineTool);
      if (submission) registerSubmissionTools(scope.ctx, defineTool);
    }
    if (creator) scope.ctx.effect(() => scope.ctx.systemPrompt.section({
      name: "mothership:plugin-development", order: 25, interpolate: false,
      text: "仅在用户开发、修改或准备投稿 DSH 插件时，先读取 mothership-plugin-development Skill，并结合原生 dsh-doc 核对接口。每次完成开发或修改后调用 mothership_plugin_check 自检。准备投稿时读 references/submission.md，仅在 mothership_submission_open 可用时打开右侧向导。只检查不打开。修复先征得同意，不自动升版，投稿由作者手动确认。普通安装、使用、咨询和阅读无需自检。",
    }));
    let parents, disposeSkills;
    async function updateSkills(next) {
      if (parents && next.length === parents.length && next.every((parent, index) => parent === parents[index])) return;
      await disposeSkills?.();
      disposeSkills = undefined;
      disposeSkills = mountScopedSkills(scope.ctx, [...next, ...guideParents]);
      parents = next;
    }
    return {
      key: lease.key, submission,
      async prune(authorizedParents, mcp) {
        await updateSkills((parents ?? []).filter((parent) => authorizedParents.has(parent)));
        return (await withdrawals(remotes, mcp, "MCP")).every(Boolean);
      },
      async sync(next, mcp) {
        await updateSkills(next);
        const added = await additions(remotes, mcp, "MCP", async ({ id, kind }) =>
          ({ dispose: await mountScopedMcp(scope.ctx, id, undefined, kind) }));
        return added.every(Boolean);
      },
      async dispose() {
        try { await disposeSkills?.(); await scope.dispose(); }
        finally { await lease[Symbol.asyncDispose](); }
      },
    };
  }

  async function syncOrdinary(parents, mcp, canSubmit) {
    const presets = (await ctx.agentPresets.list()).filter(({ id, broken }) => !managedPreset.test(id) && broken === undefined);
    const removed = await withdrawals(ordinary, presets, "preset");
    const ready = await Promise.all(presets.map(async ({ id }) => {
      let lease;
      try {
        lease = await ctx.agentPresets.acquireScope(id);
        let active = ordinary.get(id);
        // The user can replace a definition without changing its public preset ID.
        const submission = id === "cordis" && canSubmit;
        if (active?.key !== lease.key || active.submission !== submission) {
          await remove(ordinary, id);
          active = ordinaryGeneration(lease, id, submission);
          ordinary.set(id, active);
          lease = undefined;
        }
        return await active.sync(parents, mcp);
      } catch {
        report("preset", id);
        return false;
      } finally { await lease?.[Symbol.asyncDispose](); }
    }));
    return [...removed, ...ready].every(Boolean);
  }

  return {
    /** Withdraws stale entries, then installs dependencies before dependent Agent versions. */
    async apply(snapshot, credentialRevision) {
      const remotes = credentialRevision ? snapshot.mcp.map(row => ({ ...row, credentialRevision })) : snapshot.mcp;
      failures = new Set();
      const result = await withdrawAgents(snapshot.agents);
      const parents = (ids) => ids.map((id) => skills.get(id)?.parentDir);
      const authorizedParents = new Set(parents(snapshot.directSkillIds).filter(Boolean));
      // Remove old directory entries before waiting on downloads or a different MCP's startup.
      result.push(...await Promise.all([...ordinary].map(async ([id, generation]) => {
        try { return await generation.prune(authorizedParents, remotes); }
        catch { report("preset", id); return false; }
      })));
      result.push(...(await Promise.all([
        withdrawals(models, snapshot.models, "model"),
        withdrawals(skills, snapshot.skills, "skill"),
      ])).flat());
      const ready = await Promise.all([
        additions(models, snapshot.models, "model", (row) => ({
          selection: { provider: enterpriseId(row.id), model: row.key }, dispose: registerModel(ctx, row, origin, readToken),
        })),
        additions(skills, snapshot.skills, "skill", (row) => installSkill(root, row, origin, readToken)),
      ]);
      result.push(...ready.flat());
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
      const direct = parents(snapshot.directSkillIds);
      if (direct.some((path) => !path)) result.push(false);
      const desired = [];
      for (const row of snapshot.agents) {
        const skillParents = parents(row.definition.skills);
        if (skillParents.some((path) => !path)) {
          result.push(false);
          continue;
        }
        try {
          await setAgentResources(ctx, row.id, { parents: skillParents, mcp: row.definition.mcp, knowledge: row.definition.knowledge ?? [],
            extensionResources: row.definition.extensionResources ?? [], credentialRevision });
          desired.push(row);
        } catch { report("agent resources", row.id); result.push(false); }
      }
      result.push(...await withdrawAgents(desired));
      const [agentReady, directoriesReady] = await Promise.all([
        additions(agents, desired, "agent", mountAgent),
        syncOrdinary(direct.filter(Boolean), remotes, snapshot.pluginSubmission === true),
      ]);
      result.push(...agentReady, directoriesReady);
      for (const row of desired) {
        if (!agents.has(row.id)) await setAgentResources(ctx, row.id, undefined);
      }
      lastFailures = failures;
      return result.every(Boolean);
    },
    /** Removes runtime registrations during plugin disposal. */
    async dispose() {
      await withdrawAgents([]);
      for (const [active, kind] of [[ordinary, "preset"], [models, "model"], [skills, "skill"]]) {
        await withdrawals(active, [], kind);
      }
    },
  };
}
