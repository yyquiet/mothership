import { expect, setSystemTime, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile, readFile, chmod, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPackager } from "../image/plugin-packager.mjs";
import { createLedger } from "../image/plugin-ledger.mjs";
import { createSources } from "../image/app-export/sources.mjs";
import { createExportHost, uploadArchive } from "../image/app-export/jobs.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const signal = AbortSignal.timeout(60000);
const handoff = "a".repeat(64),
  binding = "workbench-binding";
const brand = { name: "Example" },
  descriptor = { templateSha256: sha("fixture") };
const app = { name: "My app", version: "1.0.0", description: "", brand, binding };
async function fixture(run) {
  const home = await mkdtemp(join(tmpdir(), "export-host-"));
  const profile = join(home, "profile"),
    workspace = join(home, "workspace"),
    scratch = join(home, "temp");
  try {
    await mkdir(scratch);
    const rows = [];
    for (const name of ["z", "a"]) {
      const dir = join(workspace, name);
      await mkdir(dir, { recursive: true });
      await mkdir(join(profile, "node_modules"), { recursive: true });
      await symlink(dir, join(profile, "node_modules", name));
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name,
          version: "1.0.0",
          type: "module",
          main: "index.js",
          dsh: { bundle: { patch: "./patch.json" } },
        }),
      );
      await writeFile(join(dir, "index.js"), "export function apply() {}");
      await writeFile(join(dir, "patch.json"), JSON.stringify([{ insert: [{ id: name, name }] }]));
      rows.push({
        name,
        version: "1.0.0",
        installed: true,
        availability: "profile",
        enabled: name === "z",
        source: name === "z" ? "link:" + dir : "1.0.0",
      });
    }
    rows.push({ ...rows[0], name: "@mothership/dsh-app-export" }, { ...rows[0], name: "native", official: true });
    const installed = async () => rows;
    const pack = createPackager({ home, profile, workspace, installed });
    const ledger = createLedger(home);
    const runtime = {};
    const sources = createSources({ pack, ledger, profile, installed, runtime: () => runtime });
    await run({ scratch, sources, rows, workspace, pack, ledger, runtime, profile });
    expect(await readdir(scratch)).toEqual([]);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
}

test("only selected business bundles in native order, with immutable checked bytes, release on hit or completion", () =>
  fixture(async ({ scratch, sources, workspace }) => {
    const rows = await sources.projects(signal);
    expect(rows).toMatchObject([
      { name: "z", enabled: true, source: "local" },
      { name: "a", enabled: false, source: "npm" },
    ]);
    const claims = [],
      uploads = [],
      id = randomUUID();
    let builds = 0,
      delivered;
    const host = createExportHost({
      scratch,
      sources,
      readBrand: async () => ({ brand }),
      descriptor: async () => descriptor,
      projectBrand: (brand) => ({ brand }),
      build: async ({ plugins, output }) => {
        builds++;
        const bytes = await readFile(plugins[0].path);
        delivered = sha(bytes);
        await writeFile(output, bytes);
        return { bytes: bytes.length, artifactSha256: delivered };
      },
      async request(path, options) {
        if (path === "/claims") {
          claims.push([options.json, options.handoff]);
          if (claims.length === 1) return { state: "waiting" };
          if (claims.length === 2) throw Error("transport " + handoff);
          return { state: "claimed", id, handoff };
        }
        uploads.push([path, options.handoff]);
        if (path.endsWith("/uploads")) return { partBytes: 1024, received: [] };
      },
    });
    const selected = rows.map((r) => r.name).reverse();
    const first = await host.preview({ ...app, selected });
    expect(first.input.plugins.map((p) => p.name)).toEqual(["z", "a"]);
    await host.prepare({ binding, previewId: first.previewId });
    await host.release({ binding, previewId: first.previewId });
    claims.length = 0;
    expect(builds).toBe(0);
    await chmod(join(workspace, "z", "index.js"), 0o755);
    const second = await host.preview({ ...app, selected });
    expect(second.input.plugins[0].sha256).not.toBe(first.input.plugins[0].sha256);
    await writeFile(join(workspace, "z", "index.js"), "export function apply() { return 2 }");
    const command = { binding, previewId: second.previewId };
    await expect(host.prepare({ ...command, binding: "other" })).rejects.toMatchObject({
      code: "APP_EXPORT_SOURCE_CHANGED",
    });
    expect(host.start).toBeUndefined();
    expect(await host.prepare(command)).toBeUndefined();
    await host.prepare(command);
    await expect(host.preview({ ...app, selected })).rejects.toMatchObject({ code: "OPERATION_BUSY" });
    // No more browser RPCs, even when the first attempts find no task or lose their response.
    await host.idle();
    expect(claims).toEqual(Array(3).fill([{ previewId: second.previewId }, undefined]));
    expect(uploads[0]).toEqual(["/" + id + "/uploads", handoff]);
    expect(uploads.at(-1)).toEqual(["/" + id + "/complete", handoff]);
    expect(builds).toBe(1);
    expect(delivered).toBe(second.input.plugins[0].sha256);
    await host.dispose();
  }), 30_000);

async function withPreview(request, exercise) {
  await fixture(async ({ sources, scratch }) => {
    const host = createExportHost({
      scratch,
      sources,
      readBrand: async () => ({ brand }),
      projectBrand: (brand) => ({ brand }),
      descriptor: async () => descriptor,
      request,
    });
    try {
      const { previewId } = await host.preview({ ...app, selected: ["z"] });
      await exercise(host, { binding, previewId }, scratch);
    } finally {
      await host.dispose();
    }
  });
}

test("a refreshed tab replaces only its own unconfirmed snapshot, keeping the previous one if freezing fails", async () => {
  const requests = [];
  await withPreview(
    async (path, { json }) => {
      requests.push([path, json]);
      return { state: "closed" };
    },
    async (host, old, scratch) => {
      await expect(host.preview({ ...app, binding: "other", selected: ["a"] })).rejects.toMatchObject({
        code: "OPERATION_BUSY",
      });
      await expect(host.preview({ ...app, selected: ["missing"] })).rejects.toMatchObject({
        code: "APP_EXPORT_SOURCE_CHANGED",
      });
      expect(await readdir(scratch)).toEqual([expect.stringContaining(old.previewId)]);
      const next = await host.preview({ ...app, selected: ["a"] });
      await host.release(old);
      await expect(host.prepare(old)).rejects.toMatchObject({ code: "APP_EXPORT_SOURCE_CHANGED" });
      expect(await readdir(scratch)).toEqual([expect.stringContaining(next.previewId)]);
      await host.prepare({ binding, previewId: next.previewId });
      await host.idle();
      expect(requests).toEqual([["/claims", { previewId: next.previewId }]]);
      expect(await readdir(scratch)).toEqual([]);
    },
  );
});

test("unprepare stops the current claim, and a late response cannot start or release a retry", async () => {
  const pending = [Promise.withResolvers(), Promise.withResolvers()];
  const signals = [];
  await withPreview(
    async (path, { signal }) => {
      signals.push(signal);
      return pending[signals.length - 1].promise;
    },
    async (host, command, scratch) => {
      await host.prepare(command);
      const first = host.idle();
      await host.unprepare({ ...command, binding: "other" });
      expect(signals[0].aborted).toBe(false);
      await host.unprepare(command);
      expect(signals[0].aborted).toBe(true);
      await host.prepare(command);
      pending[0].resolve({ state: "claimed", id: randomUUID(), handoff });
      await first;
      expect(signals).toHaveLength(2);
      expect(await readdir(scratch)).toHaveLength(1);
      await expect(host.preview({ ...app, selected: ["z"] })).rejects.toMatchObject({ code: "OPERATION_BUSY" });
      pending[1].resolve({ state: "closed" });
      await host.idle();
      expect(await readdir(scratch)).toEqual([]);
    },
  );
});

test("an expired preview cannot start a claim", async () => {
  let calls = 0;
  await withPreview(
    async () => {
      calls++;
      return { state: "closed" };
    },
    async (host, command) => {
      try {
        setSystemTime(Date.now() + 601_000);
        await expect(host.prepare(command)).rejects.toMatchObject({ code: "APP_EXPORT_SOURCE_CHANGED" });
        expect(calls).toBe(0);
      } finally {
        setSystemTime();
      }
    },
  );
});

test("retrying before expiry renews a single claim window even across the preview deadline", async () => {
  const pending = Promise.withResolvers();
  let calls = 0;
  await withPreview(
    async () => (++calls === 1 ? pending.promise : { state: "closed" }),
    async (host, command, scratch) => {
      const start = Date.now();
      try {
        setSystemTime(start + 541_000);
        await host.prepare(command);
        setSystemTime(start + 599_000);
        await host.prepare(command);
        expect(calls).toBe(1);
        setSystemTime(start + 602_000);
        pending.resolve({ state: "waiting" });
        await host.idle();
        expect(calls).toBe(2);
        expect(await readdir(scratch)).toEqual([]);
      } finally {
        setSystemTime();
      }
    },
  );
});

test("an unanswered preparation expires independently and can be tried again", async () => {
  const pending = Promise.withResolvers();
  let calls = 0;
  await withPreview(
    async () => (++calls === 1 ? pending.promise : { state: "closed" }),
    async (host, command, scratch) => {
      try {
        await host.prepare(command);
        setSystemTime(Date.now() + 61_000);
        pending.resolve({ state: "waiting" });
        await host.idle();
        expect(calls).toBe(1);
        expect(await readdir(scratch)).toHaveLength(1);
        await host.prepare(command);
        await host.idle();
        expect(calls).toBe(2);
        expect(await readdir(scratch)).toEqual([]);
      } finally {
        setSystemTime();
      }
    },
  );
});

test("a separate local installation supersedes a stale same-name enterprise receipt", () =>
  fixture(async ({ sources, rows, pack, ledger, profile, workspace }) => {
    const { bytes, preview } = await pack.freeze("installed/z");
    const archiveId = await ledger.archive(bytes, preview.sha256);
    const active = { ...preview, versionId: randomUUID(), archiveId, identity: "old-installation" };
    const row = {
      id: randomUUID(),
      workspaceId: randomUUID(),
      resourceId: randomUUID(),
      generation: 1,
      policy: "allowed",
      active,
    };
    await ledger.save(row);
    const dir = join(workspace, "z");
    const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    manifest.version = rows[0].version = "1.0.1";
    await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
    expect((await sources.projects(signal))[0]).toMatchObject({ name: "z", source: "local", unavailable: false });
    await sources.freeze(["z"], signal, async ({ plugin }) => {
      expect(plugin).toMatchObject({ name: "z", source: "local", version: "1.0.1" });
      expect(plugin.resourceId).toBeUndefined();
    });
    const alias = join(workspace, "alias.tgz");
    await symlink(ledger.source(archiveId), alias);
    rows[0].source = "file:" + alias;
    expect((await sources.projects(signal))[0]).toMatchObject({ unavailable: true, reason: "managedMismatch" });
    const local = join(workspace, "z.tgz");
    await writeFile(local, (await pack.freeze("installed/z")).bytes);
    rows[0].source = "file:" + local;
    expect((await sources.projects(signal))[0]).toMatchObject({ name: "z", source: "local", unavailable: false });
    const stat = await lstat(join(profile, "node_modules", "z"), { bigint: true });
    active.identity = [stat.dev, stat.ino, stat.birthtimeNs].join("/");
    await ledger.save(row);
    expect((await sources.projects(signal))[0]).toMatchObject({
      name: "z",
      unavailable: true,
      reason: "managedMismatch",
    });
    await expect(sources.freeze(["z"], signal, async () => {})).rejects.toMatchObject({
      code: "APP_EXPORT_SOURCE_CHANGED",
    });
    rows[0].source = "file:" + ledger.source(archiveId);
    expect((await sources.projects(signal))[0]).toMatchObject({ name: "z", unavailable: true, source: "enterprise" });
  }));

test("an unavailable business bundle remains visible without publishing native diagnostics", () =>
  fixture(async ({ rows, sources, ledger }) => {
    rows[0].error = "secret-path";
    rows[1].version = "broken";
    const projects = await sources.projects(signal);
    expect(projects).toMatchObject([
      { name: "z", unavailable: true, reason: "loadFailed" },
      { name: "a", unavailable: true, reason: "invalidVersion" },
    ]);
    expect(JSON.stringify(projects)).not.toContain("secret-path");
    rows[0].error = undefined;
    rows[0].source = "file:" + ledger.source(randomUUID());
    rows[1].source = undefined;
    expect(await sources.projects(signal)).toMatchObject([
      { name: "z", unavailable: true, reason: "managedMismatch" },
      { name: "a", unavailable: true, reason: "missingSource" },
    ]);
    await expect(sources.freeze(["z"], signal, async () => {})).rejects.toThrow();
  }));

test("a broken managed cache recovers only the authorized exact archive and never falls back to personal", () =>
  fixture(async ({ sources, rows, pack, ledger, runtime, profile }) => {
    const { bytes, preview } = await pack.freeze("installed/z");
    const archiveId = await ledger.archive(bytes, preview.sha256);
    const stat = await lstat(join(profile, "node_modules", "z"), { bigint: true });
    const active = {
      ...preview,
      versionId: randomUUID(),
      archiveId,
      identity: [stat.dev, stat.ino, stat.birthtimeNs].join("/"),
    };
    const row = {
      id: randomUUID(),
      workspaceId: randomUUID(),
      resourceId: randomUUID(),
      generation: 1,
      policy: "allowed",
      active,
    };
    await ledger.save(row);
    rows[0].source = "file:" + ledger.source(archiveId);
    runtime.context = async () => row;
    runtime.exact = async () => ({ ...row, versionId: active.versionId, definition: preview });
    let downloads = 0;
    runtime.download = async (id, version) => {
      expect([id, version]).toEqual([row.resourceId, active.versionId]);
      downloads++;
      return new Response(bytes);
    };
    expect((await sources.projects(signal))[0].source).toBe("enterprise");
    await writeFile(ledger.source(archiveId), "bad");
    expect(
      await sources.freeze(["z"], signal, async ({ bytes: b }) => expect(sha(b)).toBe(preview.sha256)),
    ).toBeUndefined();
    expect(downloads).toBe(1);
    runtime.exact = async () => {
      throw Object.assign(Error("denied"), { status: 403 });
    };
    expect((await sources.projects(signal))[0]).toMatchObject({
      name: "z",
      source: "enterprise",
      unavailable: true,
      reason: "denied",
    });
    await expect(sources.freeze(["z"], signal, async () => {})).rejects.toThrow();
    expect(downloads).toBe(1);
  }));

test("resuming a multipart upload skips confirmed bytes and retries the same digest after lost acknowledgement", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "host-part-")), "app");
  try {
    await writeFile(file, "1234567");
    const sent = [];
    await uploadArchive({
      output: file,
      id: randomUUID(),
      handoff,
      signal,
      receipt: { bytes: 7, artifactSha256: sha("1234567") },
      request: async (path, { bytes, digest }) => {
        if (path.endsWith("/uploads")) return { partBytes: 3, received: [1] };
        if (path.endsWith("/complete")) return null;
        expect(digest).toBe(sha(bytes));
        sent.push([path.split("/").at(-1), bytes.toString()]);
        if (sent.length === 1) throw Error("transport");
      },
    });
    expect(sent).toEqual([
      ["2", "456"],
      ["2", "456"],
      ["3", "7"],
    ]);
  } finally {
    await rm(join(file, ".."), { recursive: true, force: true });
  }
});

test.each(["git+https://example.invalid/project.git#" + "a".repeat(40), "a@1.0.0"])(
  "rebuilds pnpm %s content with verified store hardlinks, rejecting other links",
  (spec) =>
    fixture(async ({ rows, sources, profile, workspace }) => {
      const { link, rename } = await import("node:fs/promises");
      const store = join(profile, "..", ".pnpm-store", "v11");
      rows[1].source = spec;
      await rm(join(profile, "node_modules", "a"));
      const root = join(profile, "node_modules", "a");
      await rename(join(workspace, "a"), root);
      await writeFile(
        join(profile, "node_modules", ".modules.yaml"),
        JSON.stringify({
          packageManager: "pnpm@11.28.5",
          storeDir: store,
          hoistedLocations: { "a@1.0.0": ["node_modules/a"] },
        }),
      );
      const digest = createHash("sha512")
        .update(await readFile(join(root, "index.js")))
        .digest("hex");
      const folder = join(store, "files", digest.slice(0, 2));
      await mkdir(folder, { recursive: true });
      const path = join(folder, digest.slice(2));
      await link(join(root, "index.js"), path);
      await sources.freeze(["a"], signal, async ({ plugin }) => {
        expect(plugin.source).toBe(spec.startsWith("git") ? "git" : "npm");
      });
      await rename(path, path + ".tampered");
      await expect(sources.freeze(["a"], signal, async () => {})).rejects.toMatchObject({ code: "unsafe-file" });
    }),
);

test.each(["quota", "cancel", "disk", "descriptor"])("cleans frozen data and reports a safe %s outcome", (scenario) =>
  fixture(async ({ sources, scratch }) => {
    const id = randomUUID();
    const failures = [];
    const started = Promise.withResolvers();
    let generation = 0;
    const host = createExportHost({
      scratch,
      sources,
      readBrand: async () => ({ brand }),
      projectBrand: (brand) => ({ brand }),
      descriptor: async () => (scenario === "descriptor" ? { templateVersion: String(generation++) } : descriptor),
      build: async ({ signal }) => {
        started.resolve();
        if (scenario === "cancel")
          await new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          );
        if (scenario === "disk") throw Object.assign(Error("/private/internal"), { code: "ENOSPC" });
        return { bytes: 1, artifactSha256: sha("a") };
      },
      async request(path, { json }) {
        if (path === "/claims") return { state: "claimed", id, handoff };
        if (path.endsWith("/fail")) failures.push(json);
        else throw Object.assign(Error("/private/internal"), { code: "APP_EXPORT_QUOTA_EXCEEDED", status: 409 });
      },
    });
    try {
      const { previewId } = await host.preview({ ...app, selected: ["a"] });
      await host.prepare({ previewId, binding });
      if (scenario === "cancel") {
        await started.promise;
        expect(host.progress({ id, binding: "other" })).toBeNull();
        host.cancel({ id, binding });
      }
      await host.idle();
      expect(failures).toEqual([
        {
          code:
            scenario === "quota"
              ? "APP_EXPORT_QUOTA_EXCEEDED"
              : scenario === "descriptor"
                ? "APP_EXPORT_SOURCE_CHANGED"
                : "APP_EXPORT_INTERRUPTED",
        },
      ]);
    } finally {
      await host.dispose();
    }
  }),
);

test("restart sweeps only expired, workspace-owned snapshots", () =>
  fixture(async ({ scratch, sources }) => {
    const { utimes } = await import("node:fs/promises");
    const scope = randomUUID();
    const stale = join(scratch, "mothership-export-" + sha(scope).slice(0, 16) + "-" + randomUUID());
    const other = join(scratch, "mothership-export-" + sha("other").slice(0, 16) + "-" + randomUUID());
    for (const path of [stale, other]) {
      await mkdir(path);
      await utimes(path, new Date(0), new Date(0));
    }
    const host = createExportHost({
      scope,
      scratch,
      sources,
      readBrand: async () => ({ brand }),
      projectBrand: (brand) => ({ brand }),
      descriptor: async () => descriptor,
    });
    try {
      await host.preview({ ...app, selected: ["z"] });
    } finally {
      await host.dispose();
    }
    expect(await readdir(scratch)).toEqual([other.split("/").at(-1)]);
    await rm(other, { recursive: true });
  }));

test("a revoked selection cannot submit, while a changed browser binding removes access entirely", async () => {
  const { createExportApi } = await import("../image/app-export/api.mjs");
  const data = { enabled: true, limits: { maxBundles: 50, maxBytes: 1024 }, items: [] };
  let scope = "a",
    hidden = false,
    writes = 0;
  const api = createExportApi(
    {},
    () => (hidden = true),
    async (_, options) => {
      if (options.method === "POST") {
        writes++;
        return new Response(null, { status: 403 });
      }
      return Response.json({ data, requestId: randomUUID() }, { headers: { "x-mothership-plugin-binding": scope } });
    },
  );
  await api.list();
  await expect(api.create({})).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(hidden).toBe(false);
  scope = "b";
  await expect(api.list()).rejects.toMatchObject({ status: 403 });
  expect(hidden).toBe(true);
  expect(writes).toBe(1);
});

test("a lost PUT followed by a pending lease uses the authenticated receipt before replaying", async () => {
  const dir = await mkdtemp(join(tmpdir(), "host-busy-"));
  const output = join(dir, "app");
  try {
    await writeFile(output, "123");
    const id = randomUUID(),
      calls = [];
    let puts = 0;
    const receipt = { bytes: 3, artifactSha256: sha("123") };
    await uploadArchive({
      output,
      id,
      handoff,
      signal,
      receipt,
      request: async (path, options) => {
        calls.push([path, options.handoff, options.signal === signal, options.json, options.digest]);
        if (path.endsWith("/uploads")) return { partBytes: 3, received: puts >= 2 ? [1] : [] };
        if (path.endsWith("/complete")) return null;
        if (++puts === 1) throw Error("lost response");
        if (puts === 2) throw Object.assign(Error(), { status: 409, code: "UPLOAD_IN_PROGRESS" });
      },
    });
    const query = ["/" + id + "/uploads", handoff, true, { size: 3, sha256: receipt.artifactSha256 }, undefined];
    const put = ["/" + id + "/uploads/1", handoff, true, undefined, receipt.artifactSha256];
    expect(calls).toEqual([query, put, query, put, query, ["/" + id + "/complete", handoff, true, {}, undefined]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("upload authorization denial is terminal even if a response claims a pending lease", async () => {
  let attempts = 0;
  await expect(
    uploadArchive({
      output: "unused",
      id: randomUUID(),
      handoff,
      signal,
      receipt: { bytes: 3, artifactSha256: sha("123") },
      request: async () => {
        if (++attempts === 1) throw Object.assign(Error(), { status: 403, code: "UPLOAD_IN_PROGRESS" });
        throw Object.assign(Error(), { status: 403 });
      },
    }),
  ).rejects.toMatchObject({ status: 403 });
  expect(attempts).toBe(1);
});

test("a preview rejects duplicate inserts across bundles but permits an ordered override", () =>
  fixture(async ({ sources, workspace }) => {
    const path = join(workspace, "a", "patch.json");
    await writeFile(path, JSON.stringify([{ insert: [{ id: "z", name: "a" }] }]));
    await expect(sources.freeze(["a", "z"], signal, async () => {})).rejects.toMatchObject({
      packageName: "a",
      code: "manifest",
      diagnostic: { rule: "bundle-duplicate-entry", reference: "z" },
    });
    await writeFile(path, JSON.stringify([{ id: "z", disabled: true }, { insert: [{ id: "a", name: "a" }] }]));
    await sources.freeze(["a", "z"], signal, async () => {});
  }));
