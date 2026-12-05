import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

async function fixture(run, readLimits) {
  const root = await mkdtemp(join(tmpdir(), "d2-pack-"));
  try {
    const workspace = join(root, "workspace"),
      scratch = join(root, "scratch");
    const project = join(workspace, "weekly");
    await mkdir(project, { recursive: true });
    await mkdir(scratch);
    const manifest = {
      name: "weekly-probe",
      version: "1.0.0",
      type: "module",
      main: "host.mjs",
      engines: { dsh: "0.2.2-rc.5" },
      dsh: { bundle: { patch: "./patch.json" } },
      scripts: { prepack: "touch " + join(root, "ran") },
      files: ["host.mjs", "patch.json"],
    };
    await writeFile(join(project, "package.json"), JSON.stringify(manifest));
    await writeFile(join(project, "host.mjs"), "export function apply() {}");
    await writeFile(
      join(project, "patch.json"),
      JSON.stringify([{ insert: [{ id: "weekly-probe", name: "weekly-probe" }] }]),
    );
    await writeFile(join(project, "draft.txt"), "private draft");
    const { createPackager } = await import("../image/plugin-packager.mjs").catch(() => ({}));
    expect(typeof createPackager).toBe("function");
    const sent = [];
    const pack = createPackager({
      workspace,
      readLimits,
      scratch,
      installed: async () => [],
      origin: "http://127.0.0.1",
      fetcher: async (_, options) => {
        expect([...new Headers(options.headers).keys()].sort()).toEqual(["authorization", "content-type"]);
        expect(options.redirect).toBe("error");
        sent.push({ sha256: createHash("sha256").update(options.body).digest("hex"), size: options.body.length });
        return Response.json({ id: randomUUID() });
      },
    });
    await run({ pack, project, manifest, root, sent });
    expect(await readdir(scratch)).toEqual([]);
    expect(await readFile(join(root, "ran")).catch((e) => e.code)).toBe("ENOENT");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const auth = () => ({ id: randomUUID(), token: "A".repeat(43) });
test("the confirmed npm distribution contains only published files and matches the uploaded bytes", () =>
  fixture(async ({ pack, sent }) => {
    const [project] = await pack.projects();
    const preview = await pack.preview(project.id);
    expect(preview.files.map((f) => f.path)).toEqual(["host.mjs", "package.json", "patch.json"]);
    expect(preview.packageName).toBe("weekly-probe");
    const result = await pack.upload(project.id, preview, auth());
    expect(sent).toEqual([{ sha256: preview.sha256, size: preview.size }]);
    expect(result.submissionId).toMatch(/^[\da-f-]{36}$/);
  }));
test("a changed source returns its new preview, digest mismatch never uploads unconfirmed bytes", () =>
  fixture(async ({ pack, project }) => {
    const [p] = await pack.projects(),
      preview = await pack.preview(p.id);
    await writeFile(join(project, "host.mjs"), "export const apply = () => {};");
    const result = await pack.upload(p.id, preview, auth());
    expect(result.changed.sha256).not.toBe(preview.sha256);
    expect(result.submissionId).toBeUndefined();
  }));
test("rejects non-projects, links, sensitive config and missing built entries; cancellation cleans up", () =>
  fixture(async ({ pack, project, root }) => {
    const [p] = await pack.projects();
    await expect(pack.preview("../")).rejects.toThrow();
    await symlink(root, join(project, "linked"));
    await expect(pack.preview(p.id)).rejects.toThrow();
    await rm(join(project, "linked"));
    await writeFile(join(project, ".npmrc"), "example=true");
    await expect(pack.preview(p.id)).rejects.toThrow();
    await rm(join(project, ".npmrc"));
    await expect(pack.preview(p.id, AbortSignal.abort())).rejects.toThrow();
    await rm(join(project, "host.mjs"));
    await expect(pack.preview(p.id)).rejects.toThrow();
  }));
test("a native selection must match its installed name and stay under this DSH home", () =>
  fixture(async ({ root, project }) => {
    const home = join(root, "home"),
      profile = join(home, "profiles", "web"),
      modules = join(profile, "node_modules");
    await mkdir(modules, { recursive: true });
    const { cp } = await import("node:fs/promises");
    await cp(project, join(modules, "weekly-probe"), { recursive: true });
    const { createPackager } = await import("../image/plugin-packager.mjs");
    const installed = async () => [
      { name: "weekly-probe", installed: true, availability: "profile" },
      { name: "alias", installed: true, availability: "profile" },
    ];
    await symlink("weekly-probe", join(modules, "alias"));
    const pack = createPackager({
      workspace: join(root, "workspace"),
      scratch: join(root, "scratch"),
      home,
      profile,
      installed,
    });
    expect((await pack.preview("installed/weekly-probe")).packageName).toBe("weekly-probe");
    await expect(pack.preview("installed/alias")).rejects.toThrow();
    const outside = createPackager({
      workspace: join(root, "workspace"),
      scratch: join(root, "scratch"),
      home: join(root, "different-home"),
      profile,
      installed,
    });
    await expect(outside.preview("installed/weekly-probe")).rejects.toThrow();
  }));
test("in-flight cancellation removes the UUID staging directory, blocked install hooks never run", () =>
  fixture(async ({ pack, project, root, manifest }) => {
    const [p] = await pack.projects(),
      controller = new AbortController();
    const result = pack.preview(p.id, controller.signal).catch((e) => e);
    for (let i = 0; i < 100 && !(await readdir(join(root, "scratch"))).length; i++) await Bun.sleep(1);
    controller.abort();
    expect(await result).toBeInstanceOf(Error);
    expect(await readdir(join(root, "scratch"))).toEqual([]);
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({
        ...manifest,
        scripts: { ...manifest.scripts, build: "touch " + join(root, "ran"), install: "touch " + join(root, "ran") },
      }),
    );
    await expect(pack.preview(p.id)).rejects.toMatchObject({ code: "install-script" });
  }));

test.each([".git-credentials", ".config/git/credentials", ".docker/config.json"])(
  "refuses credential path %s before npm packaging",
  (path) =>
    fixture(async ({ pack, project, manifest }) => {
      await mkdir(dirname(join(project, path)), { recursive: true });
      await writeFile(join(project, path), "inert fixture");
      await writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, files: [...manifest.files, path] }));
      await expect(pack.preview("workspace/weekly")).rejects.toMatchObject({ code: "sensitive-file" });
    }),
);
test.each(["workspace", "workspace/unlisted"])("checks the selected %s manifest before entering other content", (id) =>
  fixture(async ({ pack, project, root }) => {
    const other = join(root, "workspace", "unlisted");
    await mkdir(other);
    await writeFile(join(other, ".npmrc"), "inert fixture");
    await writeFile(join(project, ".npmrc"), "inert fixture");
    await expect(pack.preview(id)).rejects.toMatchObject({ code: "unknown-project" });
  }),
);

test("validates the root package version before reading the rest of the project", () =>
  fixture(async ({ pack, project, manifest }) => {
    await writeFile(join(project, ".npmrc"), "inert fixture");
    await writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, version: "unreleased" }));
    await expect(pack.preview("workspace/weekly")).rejects.toMatchObject({ code: "manifest" });
  }),
);

test.each([
  ["compressedBytes", 32],
  ["unpackedBytes", 128],
  ["fileBytes", 8],
  ["files", 1],
])("the Host enforces the deployment %s limit on the exact selected project", async (key, value) => {
  const { defaultArchiveLimits } = await import("@mothership/plugins/inspection");
  await fixture(
    async ({ pack }) => {
      const [project] = await pack.projects();
      expect((await pack.limits())[key]).toBe(value);
      await expect(pack.preview(project.id)).rejects.toThrow();
    },
    async () => ({ ...defaultArchiveLimits, [key]: value }),
  );
});
