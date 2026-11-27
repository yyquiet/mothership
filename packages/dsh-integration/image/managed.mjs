import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const skillKey = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const bearerToken = /^[a-zA-Z0-9._~+/-]+=*$/;

/** A denied workspace has no authorized resources; transport errors are not denials. */
export const emptyManifest = { format: 1, defaultModel: null, models: [], skills: [], mcp: [], agents: [] };

/** Reads and fingerprints the member-specific manifest. */
export async function readManifest(origin, credential, signal) {
  const response = await fetch(new URL("/api/runtime/manifest", origin), {
    headers: { Authorization: "Bearer " + credential }, redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (response.status === 403) {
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
    if (!Array.isArray(rows) || rows.some((row) => !row || !uuid.test(row.id) ||
      typeof row.key !== "string" || typeof row.name !== "string" || !Number.isSafeInteger(row.number)) ||
      new Set(rows.map(({ id }) => id)).size !== rows.length) throw new Error("Invalid resource roster");
  };
  for (const rows of [manifest.models, manifest.skills, manifest.mcp, manifest.agents]) check(rows);
  for (const { credential } of manifest.models) {
    if (credential !== undefined && (typeof credential !== "string" || !bearerToken.test(credential))) {
      throw new Error("Invalid model credential");
    }
  }
  for (const agent of manifest.agents) {
    check(agent.mcp);
    const skills = agent.definition?.skills ?? [];
    if (!uuid.test(agent.definition?.model) || !Array.isArray(skills) ||
      skills.some((id) => !uuid.test(id)) || typeof agent.definition.instructions !== "string") {
      throw new Error("Invalid Agent definition");
    }
    agent.definition.skills = skills;
  }
  if (manifest.defaultModel !== null && !manifest.models.some(({ id }) => id === manifest.defaultModel)) {
    throw new Error("Invalid default model");
  }
  return { manifest, digest: createHash("sha256").update(content).digest("hex") };
}

/** Creates a process-local working directory and static plugin overlay. */
export async function prepareManaged(origin, credential) {
  if (!origin && !credential) return null;
  if (!origin || !credential) throw new Error("Incomplete Mothership runtime configuration");
  const root = await mkdtemp(join(tmpdir(), "mothership-dsh-"));
  const overlay = join(root, "managed.patch.yml");
  const status = join(root, "status.json");
  try {
    await mkdir(join(root, "skills"));
    await writeFile(overlay, JSON.stringify([
      { insert: [{ id: "mothership-managed-resources", name: "/opt/mothership/runtime-sync.mjs", config: { root } }] },
    ]), { mode: 0o400 });
    return { root, overlay, status };
  } catch (error) {
    await discardManaged(root);
    throw error;
  }
}

/** Materializes a complete version before the live filesystem provider can discover it. */
export async function installSkill(root, row) {
  if (!skillKey.test(row.key)) throw new Error("Invalid Skill identity");
  const name = "enterprise-" + row.key + "-v" + row.number;
  const { description, instructions, files = [] } = row.definition;
  if (typeof description !== "string" || typeof instructions !== "string" || !Array.isArray(files)) {
    throw new Error("Invalid Skill definition");
  }
  const stage = await mkdtemp(join(root, "skill-"));
  const destination = join(root, "skills", name);
  try {
    await writeFile(join(stage, "SKILL.md"), "---\nname: " + name + "\ndescription: " +
      JSON.stringify(description) + "\n---\n\n" + instructions + "\n", { mode: 0o444 });
    for (const file of files) {
      if (file.path.split("/").some((piece) => !/^[a-z0-9][a-z0-9_.-]*$/i.test(piece)) ||
        !/\.(md|txt|csv|json)$/i.test(file.path) || /(^|\/)skill\.md$/i.test(file.path)) throw new Error("Invalid Skill artifact path");
      const target = join(stage, file.path);
      await mkdir(dirname(target), { recursive: true, mode: 0o755 });
      await writeFile(target, file.text, { flag: "wx", mode: 0o444 });
    }
    await rename(stage, destination);
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
  return { name, dispose: async () => {
    // Move the whole bundle out of the discovery root before removing its files.
    const retired = join(root, "retired-" + row.id);
    await rename(destination, retired);
    await rm(retired, { recursive: true, force: true });
  } };
}

/** Removes the ended DSH process's working directory. */
export async function discardManaged(root) {
  await rm(root, { recursive: true, force: true });
}
