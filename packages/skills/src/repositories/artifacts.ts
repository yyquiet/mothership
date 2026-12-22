import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PublicationError } from "@mothership/publications";
import type { SkillFile, SkillInspection, SkillManifest } from "../../contracts";
import { digestBytes, sha256 } from "../services/definition";

const maxPreviewAge = 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Preview = SkillInspection & { actorId: string; expiresAt: number };
const absent = (error: unknown) => !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";

function checkedKey(value: string, pattern: RegExp) {
  if (!pattern.test(value)) throw new PublicationError(422, "制品引用无效", "SKILL_ARTIFACT_INVALID");
  return value;
}

/** Opens the package store. Files on disk are addressed only by server-generated identifiers and hashes. */
export function createSkillArtifacts(directory: string) {
  const root = resolve(directory);
  const previews = join(root, "previews");
  const objects = join(root, "objects");
  const preview = (id: string) => join(previews, checkedKey(id, uuid));
  const stage = (id: string, packageId: string) => join(preview(id), checkedKey(packageId, uuid));
  const artifact = (digest: string) => join(objects, checkedKey(digest, sha256));

  async function prune() {
    const cutoff = Date.now() - maxPreviewAge;
    for (const entry of await readdir(previews, { withFileTypes: true })) {
      if (!entry.isDirectory() || !uuid.test(entry.name)) continue;
      const path = preview(entry.name);
      try {
        if ((await lstat(path)).mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
      } catch (error) { if (!absent(error)) throw error; }
    }
  }

  return {
    /** Creates a bounded-life, administrator-private inspection directory. */
    async start() {
      await mkdir(previews, { recursive: true, mode: 0o700 });
      await prune();
      const id = crypto.randomUUID();
      await mkdir(preview(id), { mode: 0o700 });
      return id;
    },
    drop: (id: string) => rm(preview(id), { recursive: true, force: true }),
    dropPackage: (id: string, packageId: string) => rm(stage(id, packageId), { recursive: true, force: true }),
    /** Caller holds the publication lock, also held while promoting a package into a draft. */
    async collect(referenced: ReadonlySet<string>) {
      let entries;
      try { entries = await readdir(objects, { withFileTypes: true }); }
      catch (error) { if (absent(error)) return; throw error; }
      for (const entry of entries) {
        if (entry.isDirectory() && sha256.test(entry.name) && !referenced.has(entry.name))
          await rm(artifact(entry.name), { recursive: true, force: true });
      }
    },
    async stageFile(id: string, packageId: string, digest: string, bytes: Buffer) {
      const base = stage(id, packageId);
      await mkdir(base, { recursive: true, mode: 0o700 });
      const path = join(base, checkedKey(digest, sha256));
      try { await writeFile(path, bytes, { mode: 0o400, flag: "wx" }); }
      catch (error) {
        // Identical files share one immutable blob in a package.
        if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
      }
    },
    async savePreview(inspection: SkillInspection, actorId: string) {
      const record: Preview = { ...inspection, actorId, expiresAt: Date.now() + maxPreviewAge };
      await writeFile(join(preview(inspection.uploadId), "inspection.json"), JSON.stringify(record), { mode: 0o600, flag: "wx" });
    },
    async loadPreview(id: string, actorId: string) {
      const missing = new PublicationError(404, "上传检查不存在或已过期，请重新上传", "SKILL_PREVIEW_EXPIRED");
      let record: Preview;
      try { record = JSON.parse(await readFile(join(preview(id), "inspection.json"), "utf8")) as Preview; }
      catch (error) { if (absent(error)) throw missing; throw error; }
      if (record.actorId !== actorId || record.expiresAt < Date.now()) throw missing;
      return record;
    },
    /** Atomically promotes staged content by digest and permits races with the same artifact. */
    async promote(id: string, packageId: string, digest: string) {
      await mkdir(objects, { recursive: true, mode: 0o700 });
      const destination = artifact(digest);
      try { await rename(stage(id, packageId), destination); }
      catch (error) {
        if (!(error && typeof error === "object" && "code" in error &&
          ["EEXIST", "ENOTEMPTY", "ENOENT"].includes(String(error.code)))) throw error;
        if (!await lstat(destination).then((stat) => stat.isDirectory(), () => false)) throw error;
      }
    },
    /** Reads a regular file and verifies its size and digest before returning any bytes. */
    async read(manifest: SkillManifest, entry: SkillFile) {
      const unavailable = () => new PublicationError(503, "Skill 制品不可用或校验失败", "SKILL_ARTIFACT_UNAVAILABLE");
      try {
        const dir = artifact(manifest.digest);
        if (!(await lstat(dir)).isDirectory()) throw unavailable();
        const handle = await open(join(dir, checkedKey(entry.sha256, sha256)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size !== entry.size) throw unavailable();
          const bytes = await handle.readFile();
          if (bytes.length !== entry.size || digestBytes(bytes) !== entry.sha256) throw unavailable();
          return bytes;
        } finally { await handle.close(); }
      } catch { throw unavailable(); }
    },
  };
}

export type SkillArtifacts = ReturnType<typeof createSkillArtifacts>;
