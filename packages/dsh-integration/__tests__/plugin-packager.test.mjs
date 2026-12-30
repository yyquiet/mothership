import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

async function fixture(run, readLimits, uploadResponse) {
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
      fetcher: async (url, options) => {
        expect(url.pathname).toStartWith("/api/v1/runtime/plugins/uploads/");
        expect([...new Headers(options.headers).keys()].sort()).toEqual(["authorization", "content-type"]);
        expect(options.redirect).toBe("error");
        sent.push({ sha256: createHash("sha256").update(options.body).digest("hex"), size: options.body.length });
        return uploadResponse ? uploadResponse() : Response.json({ requestId: randomUUID(), data: { id: randomUUID() } });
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
test("multiple workbench sources become one native bundle and all sources are rechecked before upload", () =>
  fixture(async ({ pack, project, root, manifest, sent }) => {
    const { cp } = await import("node:fs/promises"), extra = join(root, "workspace", "extra");
    await cp(project, extra, { recursive: true });
    await writeFile(join(extra, "package.json"), JSON.stringify({ ...manifest, name: "weekly-extra" }));
    await writeFile(join(extra, "patch.json"), JSON.stringify([{ insert: [{ id: "weekly-extra", name: "weekly-extra" }] }]));
    expect(typeof pack.source).toBe("function");
    const info = await pack.source("workspace/weekly");
    expect(info.components.items.map(row => row.id)).toEqual(["weekly-probe"]);
    const input = { target: { packageName: "@team/weekly-suite", packageVersion: "1.0.0" },
      sources: [{ projectId: "workspace/weekly", entryIds: ["weekly-probe"] }, { projectId: "workspace/extra", entryIds: ["weekly-extra"] }] };
    const preview = await pack.compose(input);
    expect(preview.components.items).toHaveLength(2);
    expect(preview.compositionInput).toEqual(input);
    expect((await pack.uploadComposition(input, preview, auth())).submissionId).toMatch(/^[\da-f-]{36}$/);
    expect(sent).toEqual([{ sha256: preview.sha256, size: preview.size }]);
    await writeFile(join(extra, "host.mjs"), "export function apply(){return 2;}");
    const changed = await pack.uploadComposition(input, preview, auth());
    expect(changed.changed.sha256).not.toBe(preview.sha256);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(await readFile(join(project, "package.json"), "utf8"))).toEqual(manifest);
  }));
test("composition failures locate each selected source and keep copyable inspection guidance", () =>
  fixture(async ({ pack }) => {
    expect(typeof pack.compose).toBe("function");
    const error = await pack.compose({ target: { packageName: "@team/test", packageVersion: "1.0.0" },
      sources: [{ projectId: "workspace/does-not-exist" }] }).catch(error => error);
    expect(error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ scope: "source", projectId: "workspace/does-not-exist", code: "unknown-project" })]));
  }));
test("a platform upload rejection carries its sanitized author diagnosis through the packager", () =>
  fixture(async ({ pack }) => {
    const preview=await pack.preview("workspace/weekly");
    const error=await pack.upload("workspace/weekly",preview,auth()).catch(error=>error);
    expect(error).toMatchObject({status:422,code:"open-dependency",location:"client.js",diagnostic:{rule:"client-native-import",file:"client.js",line:168,column:30}});
    expect(JSON.stringify(error)).not.toContain("private");
  }, undefined, () => Response.json({
    requestId: randomUUID(), error: { code: "OPEN_DEPENDENCY", message: "Rejected", details: {
      location: "client.js", diagnostic: { rule: "client-native-import", file: "client.js", line: 168, column: 30, token: "private" },
    } },
  }, { status: 422 })));
test("the confirmed npm distribution contains only published files and matches the uploaded bytes", () =>
  fixture(async ({ pack, sent }) => {
    const [project] = (await pack.findProjects("workspace")).projects;
    const preview = await pack.preview(project.id);
    expect(preview.files.map((f) => f.path)).toEqual(["host.mjs", "package.json", "patch.json"]);
    expect(preview.packageName).toBe("weekly-probe");
    const result = await pack.upload(project.id, preview, auth());
    expect(sent).toEqual([{ sha256: preview.sha256, size: preview.size }]);
    expect(result.submissionId).toMatch(/^[\da-f-]{36}$/);
  }));
test("a changed source returns its new preview, digest mismatch never uploads unconfirmed bytes", () =>
  fixture(async ({ pack, project }) => {
    const [p] = (await pack.findProjects("workspace")).projects,
      preview = await pack.preview(p.id);
    await writeFile(join(project, "host.mjs"), "export const apply = () => {};");
    const result = await pack.upload(p.id, preview, auth());
    expect(result.changed.sha256).not.toBe(preview.sha256);
    expect(result.submissionId).toBeUndefined();
  }));
test.each([undefined, { node: ">=24" }])("an undeclared DSH range is recorded outside the distribution", (engines) =>
  fixture(async ({ pack, project, manifest, sent }) => {
    const local = { ...manifest, engines };
    const bytes = JSON.stringify(local, null, 2);
    await writeFile(join(project, "package.json"), bytes);
    const preview = await pack.preview("workspace/weekly");
    expect(preview.dshRange).toBe("0.2.2-rc.5");
    expect(preview.dshRangeInferred).toBe(true);
    expect(preview.files.find(file => file.path === "package.json").sha256)
      .toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(await readFile(join(project, "package.json"), "utf8")).toBe(bytes);
    expect((await pack.upload("workspace/weekly", preview, auth())).submissionId).toMatch(/^[\da-f-]{36}$/);
    expect(sent).toEqual([{ sha256: preview.sha256, size: preview.size }]);
  }));
test.each(["0.1.0", "", null])("an explicit unsupported DSH declaration is never replaced with a default: %s", (range) =>
  fixture(async ({ pack, project, manifest }) => {
    await writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, engines: { dsh: range } }));
    await expect(pack.preview("workspace/weekly")).rejects.toMatchObject({ code: "dsh-version" });
  }));
test("rejects non-projects, links, sensitive config and missing built entries; cancellation cleans up", () =>
  fixture(async ({ pack, project, root }) => {
    const [p] = (await pack.findProjects("workspace")).projects;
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
test.each(["home", "workspace"])("previews a scoped native development link inside this workbench's %s", (area) =>
  fixture(async ({ root, project }) => {
    const { cp } = await import("node:fs/promises");
    const home = join(root, "home"), profile = join(home, "profiles", "web");
    const scope = join(profile, "node_modules", "@local");
    const source = join(root, area, "测试", "weekly");
    await mkdir(scope, { recursive: true });
    await cp(project, source, { recursive: true });
    const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    await writeFile(join(source, "package.json"), JSON.stringify({ ...manifest, name: "@local/weekly-probe" }));
    await writeFile(join(source, "patch.json"), JSON.stringify([{ insert: [{ id: "weekly-probe", name: "@local/weekly-probe" }] }]));
    await symlink(source, join(scope, "weekly-probe"));
    const { createPackager } = await import("../image/plugin-packager.mjs");
    const pack = createPackager({
      workspace: join(root, "workspace"), scratch: join(root, "scratch"), home, profile,
      installed: async () => [{ name: "@local/weekly-probe", installed: true, availability: "profile", meta: { title: { zh: "周报助手", en: "Weekly helper" } } }],
    });
    expect(await pack.projects()).toContainEqual({ id: "installed/@local/weekly-probe", label: "@local/weekly-probe", packageName: "@local/weekly-probe", location: "本地已安装", displayTitle: { zh: "周报助手", en: "Weekly helper" } });
    const preview = await pack.preview("installed/@local/weekly-probe");
    expect(preview.packageName).toBe("@local/weekly-probe");
    expect(preview.projectId).toBe("installed/@local/weekly-probe");
    expect(preview.files.map(f => f.path)).toEqual(["host.mjs", "package.json", "patch.json"]);
    expect(preview.sha256).toMatch(/^[a-f0-9]{64}$/);
  }));
test("a native development link cannot read outside the workbench roots or through a credential directory", () =>
  fixture(async ({ root, project }) => {
    const { cp } = await import("node:fs/promises");
    const home = join(root, "home"), profile = join(home, "profiles", "web");
    const modules = join(profile, "node_modules");
    await mkdir(modules, { recursive: true });
    const { createPackager } = await import("../image/plugin-packager.mjs");
    const pack = createPackager({
      workspace: join(root, "workspace"), scratch: join(root, "scratch"), home, profile,
      installed: async () => [{ name: "weekly-probe", installed: true, availability: "profile" }],
    });
    const link = join(modules, "weekly-probe");
    const outside = join(root, "outside", "weekly");
    await cp(project, outside, { recursive: true });
    await symlink(outside, link);
    await expect(pack.preview("installed/weekly-probe")).rejects.toMatchObject({ code: "unknown-project" });
    await rm(link);
    const sensitive = join(home, ".ssh", "weekly");
    await cp(project, sensitive, { recursive: true });
    await symlink(sensitive, link);
    await expect(pack.preview("installed/weekly-probe")).rejects.toMatchObject({ code: "sensitive-file" });
  }));
test("in-flight cancellation removes the UUID staging directory, blocked install hooks never run", () =>
  fixture(async ({ pack, project, root, manifest }) => {
    const [p] = (await pack.findProjects("workspace")).projects,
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
      const [project] = (await pack.findProjects("workspace")).projects;
      expect((await pack.limits())[key]).toBe(value);
      await expect(pack.preview(project.id)).rejects.toThrow();
    },
    async () => ({ ...defaultArchiveLimits, [key]: value }),
  );
});

test("self-check uses the complete server catalog for native peer names and subpaths", () =>
  fixture(async ({ pack, project, manifest }) => {
    const { checkProject } = await import("../image/plugin-check.mjs");
    const check = async (peer, entry) => {
      await writeFile(join(project, "package.json"), JSON.stringify({ ...manifest, peerDependencies: { [peer]: "^0.35.5" } }));
      await writeFile(join(project, "host.mjs"), "import " + JSON.stringify(entry) + "; export function apply() {}");
      return checkProject(pack, { projectId: "workspace/weekly" });
    };
    expect((await check("sharp", "sharp")).status).toBe("passed");
    const catalog = JSON.parse(await readFile(process.env.DSH_BUILD_CATALOG, "utf8"));
    for (const name of ["@img/sharp-linux-arm64", "@img/sharp-linux-x64"]) {
      const result = await check(name, name + "/sharp.node");
      if (catalog.hostPeers[name]) expect(result.status).toBe("passed");
      else expect(result).toMatchObject({
        status: "blocked", error: { code: "open-dependency", diagnostic: { rule: "host-module-unavailable" } },
      });
    }
  }));

test("creator self-check and export inspect the submitted bytes without touching the project", () =>
  fixture(async ({ pack, project, sent }) => {
    const { checkProject } = await import("../image/plugin-check.mjs");
    const projectId = "workspace/weekly";
    const preview = await pack.preview(projectId);
    expect(await checkProject(pack, { projectId })).toMatchObject({
      status: "passed",
      name: preview.packageName,
      version: preview.packageVersion,
      size: preview.size,
      sha256: preview.sha256,
    });
    await rm(join(project, "host.mjs"));
    const rejection = await pack.preview(projectId).catch((error) => error);
    expect(rejection.code).toBe("missing-entry");
    expect(await checkProject(pack, { projectId, target: "standalone" })).toMatchObject({
      status: "blocked",
      name: "weekly-probe",
      version: "1.0.0",
      size: expect.any(Number),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      error: { code: rejection.code, suggestion: expect.any(String) },
    });
    await expect(pack.freeze(projectId)).rejects.toMatchObject({ code: rejection.code });
    await writeFile(join(project, "host.mjs"), "export function apply() {}");
    expect((await checkProject(pack, { projectId, target: "submission" })).status).toBe("passed");
    await writeFile(join(project, ".env"), "SECRET=internal");
    const blocked = await checkProject(pack, { projectId });
    expect(blocked).toMatchObject({ status: "blocked", error: { code: "sensitive-file" } });
    expect(JSON.stringify(blocked)).not.toMatch(/internal|\.env|weekly\//);
    expect(sent).toHaveLength(0);
  }));
test("creator self-check and submission follow the selected session, including a home project", () =>
  fixture(async ({ root, project }) => {
    const { createPackager } = await import("../image/plugin-packager.mjs");
    const { checkProject } = await import("../image/plugin-check.mjs");
    const home = join(root, "workspace");
    const workspace = join(root, "default");
    await mkdir(workspace);
    const pack = createPackager({ home, workspace, installed: async () => [] });
    expect(await checkProject(pack, { projectId: "workspace/weekly" }, undefined, home))
      .toMatchObject({ status: "passed", name: "weekly-probe" });
    const id = pack.sessionProject("workspace", project);
    expect(id).toMatch(/^directory\//);
    expect(pack.sessionProject("workspace/weekly", home)).toBe(id);
    expect((await pack.preview(id)).packageName).toBe("weekly-probe");
    expect((await checkProject(pack, { projectId: "workspace/weekly" }, undefined, workspace)).error.code)
      .toBe("unknown-project");
    for (const cwd of [root, join(home, ".private"), join(home, "node_modules")]) {
      expect(() => pack.sessionProject("workspace", cwd)).toThrow("unknown-project");
    }
    expect(() => pack.sessionProject("workspace/../weekly", project)).toThrow("unknown-project");
    await symlink(project, join(home, "alias"));
    expect((await checkProject(pack, { projectId: "workspace/alias" }, undefined, home)).status).not.toBe("passed");
  }));

test("tool paths follow the session folder, preserve real directory names and reject unsafe references", () =>
  fixture(async ({ root, project }) => {
    const { createPackager } = await import("../image/plugin-packager.mjs");
    const { checkProject } = await import("../image/plugin-check.mjs");
    const workspace = join(root, "workspace");
    const home = join(root, "home");
    await mkdir(home);
    const pack = createPackager({ home, workspace, installed: async () => [] });
    const results = await Promise.all(["weekly", "./weekly", project, "."].map((path, i) =>
      checkProject(pack, { path }, undefined, [workspace, workspace, home, project][i])));
    expect(results.every(row => row.status === "passed" && row.name === "weekly-probe")).toBe(true);
    expect(new Set(results.map(row => row.sha256)).size).toBe(1);
    expect(JSON.stringify(results)).not.toContain(root);
    expect(pack.projectPath("workspace", workspace)).toBe(pack.projectPath("./workspace", workspace));
    expect(pack.projectPath("workspace/weekly", workspace)).not.toBe(pack.projectPath("weekly", workspace));
    expect(pack.projectPath("demo", home)).toBe(pack.projectPath(join(home, "demo"), workspace));
    expect(pack.projectPath("demo", home)).not.toBe(pack.projectPath("demo", workspace));
    for (const path of ["", "../outside", join(root, "workspace-other"), "/etc", ".git", "node_modules/foo", "bad\\name"]) {
      expect((await checkProject(pack, { path }, undefined, workspace)).error.code).toBe("unknown-project");
    }
    expect((await checkProject(pack, { path: project, projectId: "workspace" }, undefined, home)).status).toBe("unverified");
    await symlink(project, join(home, "alias"));
    expect((await checkProject(pack, { path: join(home, "alias") }, undefined, workspace)).status).not.toBe("passed");
  }));

test("creator self-check rejects arbitrary paths and reports unavailable limits without raw errors", () =>
  fixture(
    async ({ pack, project }) => {
      const { checkProject } = await import("../image/plugin-check.mjs");
      for (const projectId of [project, "workspace/../weekly", "workspace/weekly", "installed/unknown"]) {
        const result = await checkProject(pack, { projectId });
        expect(result.status).toBe("unverified");
        expect(JSON.stringify(result)).not.toContain("private");
      }
    },
    async () => {
      throw Error("private");
    },
  ));
