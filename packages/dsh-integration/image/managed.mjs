import { createHash } from "node:crypto";
import { mkdir, mkdtemp, chmod, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const versionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const skillKey = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const providerId = (id) => `enterprise-${id}`;
const presetId = (id) => `enterprise-${id}`;

/** Reads the member-specific configuration snapshot and fingerprints it for diagnostics. */
export async function readManifest(origin, credential) {
  if (!origin && !credential) return null;
  if (!origin || !credential) throw new Error("Incomplete Mothership runtime configuration");
  const response = await fetch(new URL("/api/runtime/manifest", origin), {
    headers: { Authorization: `Bearer ${credential}` }, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Managed configuration unavailable (${response.status})`);
  const content = await response.text();
  const manifest = JSON.parse(content);
  if (manifest.format !== 1) throw new Error("Unsupported Mothership runtime manifest");
  return { manifest, digest: createHash("sha256").update(content).digest("hex") };
}

/** Fetches and writes one complete DSH launch overlay outside the user's persistent config. */
export async function prepareManaged(origin, credential) {
  const prepared = await readManifest(origin, credential);
  if (!prepared) return null;
  const { manifest, digest } = prepared;
  const root = await mkdtemp(join(tmpdir(), "mothership-dsh-"));
  const skillDir = join(root, "skills");
  try {
    await mkdir(skillDir);
    for (const skill of manifest.skills) {
      if (!versionId.test(skill.id) || !skillKey.test(skill.key) || !Number.isSafeInteger(skill.number)) throw new Error("Invalid Skill identity");
      const name = `enterprise-${skill.key}-v${skill.number}`;
      const folder = join(skillDir, name);
      await mkdir(folder);
      const { description, instructions, files } = skill.definition;
      await writeFile(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${instructions}\n`, { mode: 0o444 });
      for (const file of files ?? []) {
        if (file.path.split("/").some((piece) => !/^[a-z0-9][a-z0-9_.-]*$/i.test(piece)) ||
          !/\.(md|txt|csv|json)$/i.test(file.path) || /(^|\/)skill\.md$/i.test(file.path)) throw new Error("Invalid Skill artifact path");
        const target = join(folder, file.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.text, { flag: "wx", mode: 0o444 });
      }
      await chmod(folder, 0o555);
    }
    const providers = {};
    for (const item of manifest.models) {
      if (!versionId.test(item.id)) throw new Error("Invalid model identity");
      providers[providerId(item.id)] = {
        displayName: `${item.name} · v${item.number}`,
        apiKeyEnv: "MOTHERSHIP_RESOURCE_TOKEN",
        api: "openai-completions",
        baseURL: new URL(`/api/runtime/models/${item.id}`, origin).href,
        models: [{ id: item.key, name: item.name, contextWindow: item.contextWindow }],
      };
    }
    const skillEntries = new Map(manifest.skills.map((item) => [item.id, `enterprise-${item.key}-v${item.number}`]));
    const models = new Map(manifest.models.map((item) => [item.id, item]));
    const candidate = manifest.defaultModel && models.get(manifest.defaultModel);
    const gatewayDefault = candidate ? { provider: providerId(candidate.id), model: candidate.key } : null;
    const defaults = {};
    const mcp = (item) => {
      if (!versionId.test(item.id)) throw new Error("Invalid MCP identity");
      return {
        id: `enterprise-mcp-${item.id}`, name: "@deepseek-ai/dsh-mcp-client",
        config: { serverName: "ent_" + item.id.replaceAll("-", "").slice(0, 27),
          transport: "streamable-http", url: new URL(`/api/runtime/mcp/${item.id}`, origin).href,
          headers: { Authorization: "Bearer " + credential }, startupTimeoutMs: 7000 },
      };
    };
    const globalMcp = new Set(manifest.mcp.map(({ id }) => id));
    const presets = manifest.agents.map((item) => {
      if (!versionId.test(item.id)) throw new Error("Invalid Agent identity");
      const id = presetId(item.id);
      const model = models.get(item.definition.model);
      if (!model) throw new Error("Missing Agent model");
      defaults[id] = { provider: providerId(model.id), model: model.key };
      const references = (item.definition.skills ?? []).map((version) => skillEntries.get(version));
      if (references.some((name) => !name)) throw new Error("Missing Agent skill");
      return {
        id, name: "@deepseek-ai/dsh-agent-preset",
        config: {
          id, name: `${item.name} · v${item.number}${item.current ? "" : "（历史版本）"}`,
          description: item.definition.description, order: item.current ? 20 : 40,
          plugins: [
            { name: "/opt/mothership/persona.mjs", config: {
              text: item.definition.instructions + (references.length ? "\n\n本 Agent 配置的 Skill：" + references.join("、") : ""),
            } },
            { name: "@deepseek-ai/dsh-tool-skill" },
            { name: "@deepseek-ai/dsh-tool-fs" },
            ...item.mcp.filter(({ id }) => !globalMcp.has(id)).map(mcp),
          ],
        },
      };
    });
    const overlay = join(root, "managed.patch.yml");
    await writeFile(overlay, JSON.stringify([{ id: "llm-pi-ai", config: { providers } }, { insert: [
      { id: "enterprise-skills", name: "@deepseek-ai/dsh-skill-filesystem", config: {
        providerName: "mothership", includeDefaultRoots: false, customSkillDirs: [skillDir], watch: false,
      } },
      { id: "enterprise-default-models", name: "/opt/mothership/preset-model.mjs", config: { defaults } },
      ...manifest.mcp.map(mcp),
      ...presets,
    ] }]), { mode: 0o400 });
    return { root, overlay, digest, gatewayDefault };
  } catch (error) {
    await discardManaged(root);
    throw error;
  }
}

/** Makes old read-only bundle directories removable before discarding their generation. */
export async function discardManaged(root) {
  const { readdir } = await import("node:fs/promises");
  for (const entry of await readdir(join(root, "skills"), { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) await chmod(join(root, "skills", entry.name), 0o755).catch(() => undefined);
  }
  await rm(root, { recursive: true, force: true });
}
