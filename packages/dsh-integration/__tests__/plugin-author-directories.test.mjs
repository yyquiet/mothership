import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPackager } from "../image/plugin-packager.mjs";
import { createHash } from "node:crypto";

/** Produces a real publishable package so link changes are checked against archive bytes, not labels. */
async function readyProject(path, name, marker) {
  await writeFile(join(path, "package.json"), JSON.stringify({ name, version: "1.0.0", main: "host.mjs", dsh: { bundle: { patch: "patch.json" } } }));
  await writeFile(join(path, "host.mjs"), `export function apply() {}\nexport const marker = ${JSON.stringify(marker)};`);
  await writeFile(join(path, "patch.json"), JSON.stringify([{ insert: [{ id: "entry", name }] }]));
}

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "ms-source-directories-"));
  const home = join(root, "home"), workspace = join(root, "workspace"), profile = join(home, "profiles/web");
  await mkdir(join(profile, "node_modules/@team"), { recursive: true });
  await mkdir(workspace, { recursive: true });
  async function project(path, name) {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "package.json"), JSON.stringify({ name, version: "1.0.0", dsh: { bundle: { patch: "patch.json" } } }));
  }
  const local = join(workspace, "插件-a");
  await project(local, "@team/a");
  await project(join(workspace, "repo/plugins/deeper"), "@team/deeper");
  await symlink(local, join(profile, "node_modules/@team/a"));
  let installations = [{ name: "@team/a", installed: true, availability: "profile", enabled: false }];
  const pack = createPackager({ home, workspace, profile, installed: async () => installations });
  const uninstall = async () => { installations = []; await rm(join(profile, "node_modules/@team/a")); };
  try { await run({ root, home, workspace, profile, local, pack, project, uninstall }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test("default sources are local installations, including disabled plugins, without workspace scanning", () =>
  fixture(async ({ pack }) => {
    expect((await pack.projects()).map(row => row.label)).toEqual(["@team/a"]);
  }));

test("choosing a directory finds itself and direct children, never grandchildren", () =>
  fixture(async ({ pack, workspace, project }) => {
    expect(typeof pack.findProjects).toBe("function");
    await project(workspace, "@team/root");
    const result = await pack.findProjects("workspace");
    expect(result.projects.map(row => row.packageName).sort()).toEqual(["@team/a", "@team/root"]);
    expect(result.partial).toBe(false);
    const folders = await pack.directories("workspace");
    const repo = folders.entries.find(row => row.name === "repo");
    const plugins = (await pack.directories(repo.id)).entries.find(row => row.name === "plugins");
    expect((await pack.findProjects(plugins.id)).projects.map(row => row.packageName)).toEqual(["@team/deeper"]);
  }));

test("directory navigation returns bounded workspace choices, skips symlinks and credential folders", () =>
  fixture(async ({ pack, workspace, home }) => {
    expect(typeof pack.directories).toBe("function");
    await mkdir(join(home, ".ssh"));
    await symlink(home, join(workspace, "shortcut"));
    expect((await pack.directories()).entries.map(row => row.id).sort()).toEqual(["home", "workspace"]);
    expect((await pack.directories("workspace")).entries.map(row => row.name)).not.toContain("shortcut");
    expect((await pack.directories("home")).entries.map(row => row.name)).not.toContain(".ssh");
    await expect(pack.directories("/etc")).rejects.toMatchObject({ code: "unknown-project" });
    await expect(pack.findProjects("directory/not-issued")).rejects.toMatchObject({ code: "unknown-project" });
  }));

test("a linked local installation and a selected directory share the same project identity", () =>
  fixture(async ({ pack }) => {
    expect(typeof pack.findProjects).toBe("function");
    const installed = await pack.projects();
    const found = await pack.findProjects("workspace");
    expect(found.projects[0].id).toBe(installed[0].id);
  }));

test("a selected source directory remains readable after its native installation is removed", () =>
  fixture(async ({ pack, uninstall }) => {
    const [{ id }] = await pack.projects();
    expect((await pack.findProjects("workspace")).projects[0].id).toBe(id);
    await uninstall();
    expect(await pack.projects()).toEqual([]);
    const found = (await pack.findProjects("workspace")).projects[0];
    expect(found.id).toBe(id);
    expect((await pack.provenance([{ projectId: found.id, packageName: "@team/a" }]))[0].git).toBe("not-repository");
  }));

test("moving a native link cannot redirect a previously selected directory to another project", () =>
  fixture(async ({ pack, workspace, local, profile, project }) => {
    await readyProject(local, "@team/a", "original A");
    const [{ id }] = await pack.projects();
    const other = join(workspace, "other"); await project(other, "@team/a");
    await readyProject(other, "@team/a", "replacement B");
    await rm(join(profile, "node_modules/@team/a")); await symlink(other, join(profile, "node_modules/@team/a"));
    const [current] = await pack.projects();
    expect(current.id).not.toBe(id);
    const found = (await pack.findProjects("workspace")).projects;
    expect(found.find(row => row.path === local)?.id).toBe(id);
    expect(found.find(row => row.path === other)?.id).toBe(current.id);
    const original = await pack.preview(id), replacement = await pack.preview(current.id);
    expect(original.files.find(row => row.path === "host.mjs").sha256).toBe(createHash("sha256").update('export function apply() {}\nexport const marker = "original A";').digest("hex"));
    expect(original.sha256).not.toBe(replacement.sha256);
    // Renaming the old source must remain readable through its directory-bound identity.
    await readyProject(local, "@team/renamed", "renamed A");
    expect((await pack.preview(id)).packageName).toBe("@team/renamed");
    expect((await pack.provenance([{ projectId: id, packageName: "@team/renamed" }]))[0]).toMatchObject({ packageName: "@team/renamed", git: "not-repository" });
  }), 30_000);


test("source provenance is read separately from distribution and missing Git never requires packaging", () =>
  fixture(async ({ pack }) => {
    expect(typeof pack.provenance).toBe("function");
    const rows = await pack.provenance([{ projectId: "installed/@team/a", packageName: "@team/a" }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ projectId: "installed/@team/a", packageName: "@team/a", git: "not-repository", commit: null });
    expect(JSON.stringify(rows)).not.toContain("ms-source-directories-");
  }));

test("an unreadable current installation never falls back to the previously bound source", () =>
  fixture(async ({ pack, root, local, profile, project }) => {
    await readyProject(local, "@team/a", "old source");
    const [{ id }] = await pack.projects();
    const outside = join(root, "outside"); await project(outside, "@team/a"); await readyProject(outside, "@team/a", "outside");
    await rm(join(profile, "node_modules/@team/a")); await symlink(outside, join(profile, "node_modules/@team/a"));
    const [unreadable] = await pack.projects();
    expect(unreadable.id).not.toBe(id);
    expect((await pack.projects())[0].id).toBe(unreadable.id);
    await expect(pack.preview(unreadable.id)).rejects.toMatchObject({ code: "unknown-project" });
    expect((await pack.preview(id)).packageName).toBe("@team/a");
  }));

test("unreadable provenance returns only finite metadata and never reflects extra caller fields", () =>
  fixture(async ({ pack }) => {
    const rows = await pack.provenance([{ projectId: "directory/00000000-0000-0000-0000-000000000000", packageName: "@team/a", token: "private-token" }]);
    expect(rows[0].git).toBe("unreadable");
    expect(JSON.stringify(rows)).not.toContain("private-token");
  }));
