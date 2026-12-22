import { createHash, randomUUID } from "node:crypto";
import { constants as F } from "node:fs";
import { lstat, mkdir, open, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { validName, validVersion } from "@mothership/plugins/inspection";
import { validDigest, validId } from "../plugin-ledger.mjs";
import { runtimeRequest } from "./runtime.mjs";

const ttl = 600_000;
const claimWindow = 60_000;
const fail = (code) => {
  throw Object.assign(Error(code), { code });
};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function retry(signal, action) {
  for (let i = 0; ; i++) {
    signal.throwIfAborted();
    try {
      return await action(i);
    } catch (error) {
      // Keep the same file and attempt until cancellation or the original deadline.
      // An in-flight part may still be committing after the previous response was lost.
      const pending = error.status === 409 && error.code === "UPLOAD_IN_PROGRESS";
      if (
        error.code === "APP_EXPORT_INTEGRITY_FAILED" ||
        (error.status < 500 && ![408, 429].includes(error.status) && !pending)
      )
        throw error;
      await sleep(Math.min(15000, 500 * 2 ** i), undefined, { signal });
    }
  }
}

/** Resume only an immutable, length-bound file. Lost acknowledgements replay the same numbered bytes. */
export async function uploadArchive({
  output,
  id,
  handoff,
  signal,
  receipt,
  request = runtimeRequest,
  progress = () => {},
}) {
  const path = "/" + id;
  const send = (suffix, payload) => request(path + suffix, { signal, handoff, ...payload });
  const { bytes: size, artifactSha256: sha256 } = receipt;
  const query = async () => {
    const { partBytes, received } = (await send("/uploads", { json: { size, sha256 } })) ?? {};
    if (
      !Number.isSafeInteger(partBytes) ||
      partBytes < 1 ||
      partBytes > 128 * 1024 ** 2 ||
      !Array.isArray(received) ||
      received.length > Math.ceil(size / partBytes) ||
      !received.every((part, index) => part === index + 1)
    )
      fail("APP_EXPORT_INTEGRITY_FAILED");
    return { partBytes, confirmed: received.length };
  };
  const { partBytes, confirmed } = await retry(signal, query);
  const file = await open(output, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) fail("APP_EXPORT_INTEGRITY_FAILED");
    const buffer = Buffer.alloc(Math.min(size, partBytes));
    for (let offset = 0, part = 1; offset < size; offset += partBytes, part++) {
      signal.throwIfAborted();
      if (part <= confirmed) continue;
      const bytes = buffer.subarray(0, Math.min(size - offset, partBytes));
      let pos = 0;
      while (pos < bytes.length) {
        const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, offset + pos);
        if (!bytesRead) fail("APP_EXPORT_INTEGRITY_FAILED");
        pos += bytesRead;
      }
      const digest = sha(bytes);
      await retry(signal, async (attempt) => {
        if (attempt > 0) {
          const latest = await query();
          if (latest.partBytes !== partBytes || latest.confirmed < part - 1) fail("APP_EXPORT_INTEGRITY_FAILED");
          if (latest.confirmed >= part) return;
        }
        await send("/uploads/" + part, { bytes, digest });
      });
      progress("uploading", offset + bytes.length, size);
    }
  } finally {
    await file.close();
  }
  progress("verifying");
  await retry(signal, () => send("/complete", { json: {} }));
}

export function createExportHost({
  sources,
  descriptor,
  projectBrand,
  build,
  readBrand = (signal) => runtimeRequest("/brand", { signal }),
  request = runtimeRequest,
  scratch = tmpdir(),
  scope = process.env.DSH_HOME || "/data/home",
}) {
  const prefix = "mothership-export-" + sha(scope).slice(0, 16) + "-";
  const lifetime = new AbortController();
  let draft, active, freezing, task;
  const clean = (dir) => rm(dir, { recursive: true, force: true });
  // Only stale, private directories created for this exact workspace can be collected.
  const sweep = async () => {
    for (const entry of await readdir(scratch, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix) || !validId(entry.name.slice(prefix.length))) continue;
      const path = join(scratch, entry.name);
      const stat = await lstat(path);
      if (
        stat.isDirectory() &&
        (!process.getuid || stat.uid === process.getuid()) &&
        Date.now() - stat.mtimeMs > ttl * 2
      )
        await clean(path);
    }
  };
  const initial = sweep().catch(() => {});
  const timer = setInterval(() => void sweep().catch(() => {}), ttl);
  timer.unref();

  async function release({ binding, previewId }) {
    if (!draft || draft.previewId !== previewId || draft.binding !== binding) return;
    const old = draft;
    draft = undefined;
    clearTimeout(old.timer);
    old.claim?.controller.abort();
    await clean(old.dir);
  }
  async function preview(options) {
    if (freezing || active || draft?.claim || (draft && draft.binding !== options.binding)) fail("OPERATION_BUSY");
    try {
      freezing = freeze(options);
      return await freezing;
    } finally {
      freezing = undefined;
    }
  }
  async function freeze({ binding, selected, name, version, description }) {
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 120 ||
      !validVersion(version) ||
      typeof description !== "string" ||
      description.length > 2000 ||
      !Array.isArray(selected) ||
      !selected.length ||
      !selected.every(validName) ||
      new Set(selected).size !== selected.length
    )
      fail("VALIDATION_FAILED");
    if (selected.length > 50) fail("APP_EXPORT_BUNDLE_LIMIT");
    const previewId = randomUUID(),
      dir = join(scratch, prefix + previewId);
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(ttl)]);
    try {
      await initial;
      await mkdir(dir, { mode: 0o700 });
      const { brand, brandFallback } = await readBrand(signal);
      const projection = projectBrand(brand);
      if (brandFallback) projection.fallback = true;
      const template = await descriptor(projection.brand);
      const plugins = [],
        notes = [],
        paths = [];
      let estimatedSize = 0;
      await sources.freeze(selected, signal, async ({ plugin, bytes, enabled, dependencies }) => {
        estimatedSize += bytes.length;
        if (estimatedSize > 600 * 1024 ** 2) fail("APP_EXPORT_SIZE_LIMIT");
        const path = join(dir, plugins.length + ".tgz");
        await writeFile(path, bytes, { mode: 0o600, flag: "wx", signal });
        paths.push({ ...plugin, path });
        plugins.push(plugin);
        notes.push({ enabled, dependencies });
      });
      signal.throwIfAborted();
      const input = { ...template, name: name.trim(), version, description: description.trim(), plugins };
      // Publish only after all files have been checked. A failed refresh keeps the previous preview usable.
      const previous = draft;
      const current = {
        binding,
        previewId,
        dir,
        input,
        template,
        paths,
        brand: projection.brand,
        expires: Date.now() + ttl,
      };
      current.timer = setTimeout(() => {
        // A confirmation accepted just before expiry has its own bounded claim window.
        if (!current.claim) void release(current).catch(() => {});
      }, ttl);
      current.timer.unref();
      draft = current;
      if (previous) {
        clearTimeout(previous.timer);
        await clean(previous.dir).catch(() => {});
      }
      return { previewId, input, estimatedSize, notes, ...projection };
    } catch (error) {
      await clean(dir).catch(() => {});
      throw error;
    }
  }

  async function unprepare({ binding, previewId }) {
    if (!draft || draft.binding !== binding || draft.previewId !== previewId) return;
    draft.claim?.controller.abort();
    draft.claim = undefined;
    if (Date.now() >= draft.expires) await release(draft);
  }

  // The browser may disappear as soon as it sends the create request. Only the bound
  // runtime can obtain the upload credential, and a late reply must still own the draft.
  async function collect(snapshot, claim) {
    const { binding, previewId } = snapshot;
    const signal = AbortSignal.any([claim.controller.signal, lifetime.signal]);
    try {
      for (let delay = 250; !signal.aborted && Date.now() < claim.deadline; delay = Math.min(delay * 2, 2000)) {
        let reply;
        try {
          reply = await request("/claims", {
            json: { previewId },
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          });
        } catch (error) {
          if (error?.status < 500 && ![408, 429].includes(error.status)) return;
        }
        if (signal.aborted || Date.now() >= claim.deadline || draft !== snapshot || snapshot.claim !== claim) return;
        if (reply?.state === "closed") return await release(snapshot);
        if (reply?.state === "claimed" && validId(reply.id) && validDigest(reply.handoff)) {
          draft = undefined;
          clearTimeout(snapshot.timer);
          active = {
            id: reply.id,
            binding,
            previewId,
            controller: new AbortController(),
            progress: { stage: "building" },
          };
          return run(active, snapshot, reply.handoff);
        }
        await sleep(delay, undefined, { signal });
      }
    } finally {
      clearTimeout(claim.timer);
      if (draft === snapshot && snapshot.claim === claim) await unprepare(snapshot);
    }
  }

  async function run(job, snapshot, handoff) {
    const { id, controller } = job;
    const { dir, paths, template, input, brand } = snapshot;
    const output = join(dir, "application.tar.gz");
    const signal = AbortSignal.any([controller.signal, lifetime.signal, AbortSignal.timeout(ttl)]);
    const progress = (stage, uploaded, size) => {
      job.progress = { stage, uploaded, size };
    };
    try {
      signal.throwIfAborted();
      if (JSON.stringify(template) !== JSON.stringify(await descriptor(brand))) fail("APP_EXPORT_SOURCE_CHANGED");
      const receipt = await build({ ...input, plugins: paths, brand, output, signal });
      progress("uploading", 0, receipt.bytes);
      await uploadArchive({ output, id, handoff, signal, receipt, request, progress });
    } catch (error) {
      const code = [
        "APP_EXPORT_SOURCE_CHANGED",
        "APP_EXPORT_INTEGRITY_FAILED",
        "APP_EXPORT_SIZE_LIMIT",
        "APP_EXPORT_QUOTA_EXCEEDED",
        "ARCHIVE_MISMATCH",
        "ARTIFACT_CHANGED",
      ].includes(error?.code)
        ? error.code
        : "APP_EXPORT_INTERRUPTED";
      await request("/" + id + "/fail", { handoff, signal: AbortSignal.timeout(5000), json: { code } }).catch(() => {});
    } finally {
      await clean(dir).catch(() => {});
      active = undefined;
    }
  }

  return {
    projects: () => sources.projects(AbortSignal.any([lifetime.signal, AbortSignal.timeout(60000)])),
    preview,
    release,
    async prepare({ binding, previewId }) {
      if (active && active.binding === binding && active.previewId === previewId) return;
      if (!draft || draft.binding !== binding || draft.previewId !== previewId || Date.now() >= draft.expires)
        fail("APP_EXPORT_SOURCE_CHANGED");
      if (freezing) fail("OPERATION_BUSY");
      const deadline = Date.now() + claimWindow;
      // A retry after a lost response needs a full window, without a second poller.
      if (draft.claim && !draft.claim.controller.signal.aborted) {
        draft.claim.deadline = deadline;
        draft.claim.timer.refresh();
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), claimWindow);
      timer.unref();
      draft.claim = { controller, deadline, timer };
      task = collect(draft, draft.claim).catch(() => {});
    },
    unprepare,
    progress: ({ id, binding }) => (active && active.id === id && active.binding === binding ? active.progress : null),
    cancel({ id, binding }) {
      if (active && active.id === id && active.binding === binding) active.controller.abort();
    },
    idle: () => task,
    async dispose() {
      lifetime.abort();
      clearInterval(timer);
      await freezing?.catch(() => {});
      if (draft) await release(draft);
      await task;
    },
  };
}
