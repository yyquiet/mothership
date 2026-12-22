import { createHash, randomUUID } from "node:crypto";
import { constants as F } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

/** Resource and archive IDs are canonical lowercase UUIDs at the filesystem boundary. */
export const validId = (value) =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
/** Validates the immutable SHA-256 supplied for the reviewed version. */
export const validDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
/** Historical release envelope used for downloads and recovery, independently of current submission limits. */
export const archiveLimit = 100 * 1024 ** 2;
const directory = F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW;
const invalid = () => {
  throw new Error("unsafe-ledger");
};
const checkedId = (id) => (validId(id) ? id : invalid());
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Pin each child directory while accessing it. Linux uses the opened inode even if an ancestor is renamed. */
async function within(path, fn) {
  const handle = await open(path, directory);
  try {
    return await fn(process.platform === "linux" ? "/proc/self/fd/" + handle.fd : path, handle);
  } finally {
    await handle.close();
  }
}
async function child(parent, name, fn) {
  const path = join(parent, name);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  return within(path, fn);
}
async function regular(path, limit) {
  const h = await open(path, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const before = await h.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size > limit) invalid();
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await h.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) invalid();
      offset += bytesRead;
    }
    const after = await h.stat();
    if (after.nlink !== 1 || after.size !== before.size || after.ctimeMs !== before.ctimeMs) invalid();
    return bytes;
  } finally {
    await h.close();
  }
}
async function atomic(dir, parent, name, bytes) {
  const target = join(dir, name);
  const current = await lstat(target).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (current && (!current.isFile() || current.nlink !== 1)) invalid();
  const tmp = join(dir, randomUUID() + ".tmp");
  const handle = await open(tmp, F.O_WRONLY | F.O_CREAT | F.O_EXCL | F.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await rename(tmp, target);
    // Windows cannot flush the read-only directory handle. The file itself is synced before rename.
    if (process.platform !== "win32") await parent.sync();
  } finally {
    await handle.close();
    await unlink(tmp).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}

/** Stores immutable random-source archives and atomic per-resource journals under the persistent managed home. */
export function createLedger(home = process.env.DSH_HOME || "/data/home") {
  const access = (fn) =>
    within(home, (parent) => child(parent, "mothership", (scope) => child(scope, "plugins", fn)));
  const source = (id) => join(home, "mothership", "plugins", checkedId(id) + ".tgz");
  async function get(id) {
    return access(async (dir) => {
      let bytes;
      try {
        bytes = await regular(join(dir, checkedId(id) + ".json"), 256 * 1024);
      } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
      }
      const row = JSON.parse(bytes);
      if (
        row.resourceId !== id ||
        !validId(row.workspaceId) ||
        !validId(row.id) ||
        !Number.isSafeInteger(row.generation) ||
        row.generation < 0
      )
        invalid();
      return row;
    });
  }
  async function readArchive(bundle) {
    const bytes = await access((dir) => regular(join(dir, checkedId(bundle.archiveId) + ".tgz"), archiveLimit));
    if (bytes.length !== bundle.size || sha(bytes) !== bundle.sha256) throw Object.assign(Error("archive-integrity"), { code: "archive-integrity" });
    return bytes;
  }
  return {
    home,
    get,
    source,
    list: async () =>
      Promise.all(
        (await access((dir) => readdir(dir))).filter((n) => n.endsWith(".json")).map((n) => get(n.slice(0, -5))),
      ),
    /** Reserve a range per Host boot so an unchanged poll needs no disk write and generations survive restart. */
    reservePolicyGenerations: (minimum) =>
      access(async (dir, parent) => {
        const path = join(dir, "policy-generation");
        const previous = await regular(path, 16).then(
          (bytes) => Number(bytes.toString()),
          (error) => {
            if (error.code === "ENOENT") return 0;
            throw error;
          },
        );
        if (!Number.isSafeInteger(previous) || previous < 0) invalid();
        const first = Math.max(minimum, previous + 1);
        const last = Math.min(first + 255, 2147483647);
        if (first > last) throw Error("policy-generation-exhausted");
        await atomic(dir, parent, "policy-generation", String(last));
        return { first, last };
      }),
    save: (row) => access((dir, h) => atomic(dir, h, checkedId(row.resourceId) + ".json", JSON.stringify(row))),
    async archive(bytes, digest) {
      if (bytes.length > archiveLimit || sha(bytes) !== digest) throw Object.assign(Error("archive-integrity"), { code: "archive-integrity" });
      const id = randomUUID();
      await access((dir, h) => atomic(dir, h, id + ".tgz", bytes));
      return id;
    },
    readArchive,
    async verify(bundle) {
      await readArchive(bundle);
      return source(bundle.archiveId);
    },
    retire: (id) => access((dir, h) => atomic(dir, h, checkedId(id) + ".retired", "")),
    retired: (id) =>
      access((dir) =>
        lstat(join(dir, checkedId(id) + ".retired")).then(
          () => true,
          (e) => {
            if (e.code === "ENOENT") return false;
            throw e;
          },
        ),
      ),
    discard: (id) =>
      access((dir) =>
        unlink(join(dir, checkedId(id) + ".tgz")).catch((e) => {
          if (e.code !== "ENOENT") throw e;
        }),
      ),
  };
}
