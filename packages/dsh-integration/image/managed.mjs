import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const skillKey = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const bearerToken = /^[a-zA-Z0-9._~+/-]+=*$/;

/** A denied workspace has no authorized resources; transport errors are not denials. */
export const emptyManifest = { format: 1, defaultModel: null, models: [], directSkillIds: [], skills: [], mcp: [], agents: [] };

/** Reads and fingerprints the member-specific manifest. */
export async function readManifest(origin, credential, signal, local = false) {
  const response = await fetch(new URL("/api/runtime/manifest", origin), {
    headers: { Authorization: "Bearer " + credential }, redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (response.status === 403 || local && response.status === 401) {
    await response.body?.cancel();
    return { manifest: emptyManifest, digest: "denied" };
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Managed configuration unavailable");
  }
  const content = await response.text();
  const manifest = JSON.parse(content);
  if (manifest?.format !== 1) throw new Error("Unsupported Mothership runtime manifest");
  const check = (rows) => {
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row.id !== "string" || !uuid.test(row.id) ||
      typeof row.key !== "string" || typeof row.name !== "string" || !Number.isSafeInteger(row.number)) ||
      new Set(rows.map(({ id }) => id)).size !== rows.length) throw new Error("Invalid resource roster");
  };
  for (const rows of [manifest.models, manifest.skills, manifest.mcp, manifest.agents]) check(rows);
  const checkRemotes = rows => {
    if (rows.some(row => row.kind !== undefined && row.kind !== "mcp" && row.kind !== "knowledge")) {
      throw new Error("Invalid MCP proxy kind");
    }
  };
  checkRemotes(manifest.mcp);
  const matchesRoster = (ids, allowed) => Array.isArray(ids) && new Set(ids).size === ids.length &&
    ids.every((id) => allowed.has(id));
  const skillIds = new Set(manifest.skills.map(({ id }) => id));
  // An older manifest does not tell us which Skills are eligible for standard presets.
  if (manifest.directSkillIds === undefined) manifest.directSkillIds = [];
  if (!matchesRoster(manifest.directSkillIds, skillIds)) throw new Error("Invalid direct Skill roster");
  for (const { credential, supportsImages } of manifest.models) {
    if (supportsImages !== undefined && typeof supportsImages !== "boolean") throw new Error("Invalid model image capability");
    if (credential !== undefined && (typeof credential !== "string" || !bearerToken.test(credential))) {
      throw new Error("Invalid model credential");
    }
  }
  for (const agent of manifest.agents) {
    check(agent.mcp);
    checkRemotes(agent.mcp);
    const { description, instructions, skills = [], mcp = [], knowledge = [] } = agent.definition ?? {};
    const tools = new Set(agent.mcp.filter(row => row.kind !== "knowledge").map(({ id }) => id));
    const libraries = new Set(agent.mcp.filter(row => row.kind === "knowledge").map(({ id }) => id));
    if (typeof description !== "string" || typeof instructions !== "string" ||
      typeof agent.current !== "boolean" || !matchesRoster(skills, skillIds) ||
      !matchesRoster(mcp, tools) || mcp.length !== tools.size ||
      !matchesRoster(knowledge, libraries) || knowledge.length !== libraries.size) {
      throw new Error("Invalid Agent definition");
    }
    agent.definition = { description, instructions, skills, mcp, ...(knowledge.length ? { knowledge } : {}) };
  }
  if (manifest.defaultModel !== null && !manifest.models.some(({ id }) => id === manifest.defaultModel)) {
    throw new Error("Invalid default model");
  }
  return { manifest, digest: createHash("sha256").update(content).digest("hex") };
}

/** Creates the appearance overlay and, when configured, enterprise resource synchronization. */
export async function prepareManaged(origin, credential, consoleUrl, appearance = true) {
  const resources = Boolean(origin || credential);
  if (resources && (!origin || !credential)) throw new Error("Incomplete Mothership runtime configuration");
  let consoleOrigin;
  if (appearance && consoleUrl) {
    try {
      const url = new URL(consoleUrl);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error();
      consoleOrigin = url.origin;
    } catch { throw new Error("Invalid Mothership console URL"); }
  }
  const root = await mkdtemp(join(tmpdir(), "mothership-dsh-"));
  const overlay = join(root, "managed.patch.yml");
  const status = resources ? join(root, "status.json") : undefined;
  try {
    await mkdir(join(root, "skills"));
    await writeFile(overlay, JSON.stringify([
      { insert: [
        ...(appearance ? [{ id: "mothership-appearance", name: "/opt/mothership/appearance/host.mjs", config: consoleOrigin ? { consoleUrl: consoleOrigin } : {} }] : []),
        ...(resources ? [{ id: "mothership-managed-resources", name: "/opt/mothership/runtime-sync.mjs", config: { root } }] : []),
        ...(resources ? [{ id: "mothership-resource-viewer", name: "/opt/mothership/resources/host.mjs" }] : []),
        ...(resources ? [{ id: "mothership-plugin-market", name: "/opt/mothership/plugins/host.mjs" }] : []),
      ] },
      // Platform identity owns managed workspaces; native Settings supplies its own fallback launcher.
      { id: "ui-settings-account", disabled: true },
      { id: "ui-account-notifications", disabled: true },
    ]), { mode: 0o400 });
    return { root, overlay, status };
  } catch (error) {
    await discardManaged(root);
    throw error;
  }
}

function artifactPath(path) {
  if (typeof path !== "string" || !path || Buffer.byteLength(path) > 1024 || /[\x00-\x1f\x7f\\:*?"<>|]/.test(path) ||
      Buffer.from(path, "utf8").toString("utf8") !== path ||
      path.split("/").some((part) => !part || Buffer.byteLength(part) > 255 || /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) throw new Error("Invalid Skill artifact path");
  return path;
}

const artifactName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const artifactHash = /^[0-9a-f]{64}$/;
const limit = 20 * 1024 * 1024;

function checkArtifact(definition) {
  const { name, files, digest, totalBytes } = definition;
  if (typeof name !== "string" || !artifactName.test(name) || name.length > 64 ||
      !Array.isArray(files) || !files.length || files.length > 1000) throw new Error("Invalid Skill artifact manifest");
  const paths = new Map();
  let total = 0;
  const canonical = files.map(({ path, size, sha256 }) => {
    const segments = artifactPath(path).split("/");
    let prefix = "";
    for (const [index, segment] of segments.entries()) {
      prefix += (index === 0 ? "" : "/") + segment;
      const key = prefix.normalize("NFC").toLowerCase();
      const file = index === segments.length - 1;
      const previous = paths.get(key);
      if (previous && (previous.path !== prefix || previous.file || file)) throw new Error("Conflicting Skill artifact path");
      paths.set(key, { path: prefix, file });
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > limit || typeof sha256 !== "string" || !artifactHash.test(sha256))
      throw new Error("Invalid Skill artifact file metadata");
    total += size;
    return { path, size, sha256 };
  }).sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  if (!canonical.some(({ path }) => path === "SKILL.md") || total !== totalBytes || total > 50 * 1024 * 1024 ||
      createHash("sha256").update(JSON.stringify(canonical)).digest("hex") !== digest)
    throw new Error("Invalid Skill artifact manifest digest");
  return canonical;
}

async function downloadSkillFile(origin, credential, id, file) {
  const token = typeof credential === "function" ? await credential() : credential;
  if (typeof token !== "string" || !bearerToken.test(token)) throw new Error("Skill workspace credentials unavailable");
  const url = new URL("/api/runtime/skills/" + id + "/file", origin);
  url.searchParams.set("path", file.path);
  const response = await fetch(url, { headers: { Authorization: "Bearer " + token },
    redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Skill artifact download unavailable");
  }
  let size = 0;
  const chunks = [];
  const hash = createHash("sha256");
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > file.size) throw new Error("Skill artifact size does not match its digest");
    chunks.push(chunk);
    hash.update(chunk);
  }
  if (size !== file.size || hash.digest("hex") !== file.sha256) throw new Error("Skill artifact digest mismatch");
  return Buffer.concat(chunks, size);
}

async function writeSkillFiles(directory, entries) {
  for await (const { path, bytes } of entries) {
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o755 });
    await writeFile(target, bytes, { flag: "wx", mode: 0o444 });
  }
}

async function* legacySkill(row, name) {
  const { description, instructions, files = [] } = row.definition;
  if (typeof description !== "string" || typeof instructions !== "string" || !Array.isArray(files)) {
    throw new Error("Invalid Skill definition");
  }
  yield { path: "SKILL.md", bytes: "---\nname: " + name + "\ndescription: " +
    JSON.stringify(description) + "\n---\n\n" + instructions + "\n" };
  for (const file of files) {
    if (file.path.split("/").some((piece) => !/^[a-z0-9][a-z0-9_.-]*$/i.test(piece)) ||
      !/\.(md|txt|csv|json)$/i.test(file.path) || /(^|\/)skill\.md$/i.test(file.path))
      throw new Error("Invalid Skill artifact path");
    yield { path: file.path, bytes: file.text };
  }
}

/** Installs one complete version before its dedicated provider scan root becomes visible. */
export async function installSkill(root, row, origin, credential) {
  if (typeof row.id !== "string" || !uuid.test(row.id) || !row.definition) throw new Error("Invalid Skill identity");
  const artifact = row.definition.format === 1;
  if (!artifact && (!skillKey.test(row.key) || !Number.isSafeInteger(row.number))) throw new Error("Invalid Skill identity");
  const name = artifact ? row.definition.name : "enterprise-" + row.key + "-v" + row.number;
  const files = artifact ? checkArtifact(row.definition) : [];
  if (artifact && (!origin || (typeof credential !== "function" && (typeof credential !== "string" || !bearerToken.test(credential)))))
    throw new Error("Skill workspace credentials unavailable");
  const stage = await mkdtemp(join(root, "skill-"));
  const parentDir = join(root, "skills", row.id);
  try {
    const downloaded = async function* () {
      for (const file of files) yield { path: file.path, bytes: await downloadSkillFile(origin, credential, row.id, file) };
    };
    await writeSkillFiles(join(stage, name), artifact ? downloaded() : legacySkill(row, name));
    await rename(stage, parentDir);
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
  return { name, root: join(parentDir, name), parentDir, dispose: async () => {
    // Move the whole bundle out of the discovery root before removing its files.
    const retired = join(root, "retired-" + crypto.randomUUID());
    try { await rename(parentDir, retired); }
    catch (error) { if (error?.code === "ENOENT") return; throw error; }
    await rm(retired, { recursive: true, force: true });
  } };
}

/** Removes the ended DSH process's working directory. */
export async function discardManaged(root) {
  await rm(root, { recursive: true, force: true });
}
