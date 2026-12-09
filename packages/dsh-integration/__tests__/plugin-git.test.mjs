import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const api = await import("../image/plugin-git.mjs").catch(() => ({}));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "ms-plugin-git-"));
  const project = join(root, "repo"), home = join(root, "home"), bare = join(root, "remote.git");
  await mkdir(project); await mkdir(home);
  git(root, "init", "--bare", bare); git(project, "init", "-b", "main");
  git(project, "config", "user.name", "Fixture"); git(project, "config", "user.email", "fixture@example.test");
  await writeFile(join(project, "source.txt"), "first");
  git(project, "add", "."); git(project, "commit", "-m", "first");
  git(project, "remote", "add", "origin", bare);
  try { await run({ root, project, home, bare, options: { roots: [root], home } }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test("Git observations distinguish repository root, nested project and absent repositories", () => fixture(async ({ root, project, options }) => {
  expect(typeof api.readPluginGit).toBe("function");
  await mkdir(join(project, "plugins/helper"), { recursive: true });
  expect(await api.readPluginGit(project, options)).toMatchObject({ git: "available", directory: ".", worktree: "clean", push: "not-pushed" });
  expect((await api.readPluginGit(join(project, "plugins/helper"), options)).directory).toBe("plugins/helper");
  expect((await api.readPluginGit(root, options)).git).toBe("not-repository");
}));

test("read-only observations report real pushed HEAD and independent dirty files", () => fixture(async ({ project, options }) => {
  expect(typeof api.readPluginGit).toBe("function");
  git(project, "push", "-u", "origin", "main");
  const ref = await readFile(join(project, ".git/refs/remotes/origin/main"), "utf8");
  expect(await api.readPluginGit(project, options)).toMatchObject({ push: "pushed", worktree: "clean" });
  await writeFile(join(project, "source.txt"), "uncommitted");
  expect(await api.readPluginGit(project, options)).toMatchObject({ push: "pushed", worktree: "dirty" });
  expect(await readFile(join(project, ".git/refs/remotes/origin/main"), "utf8")).toBe(ref);
  git(project, "add", "."); git(project, "commit", "-m", "local-only");
  expect((await api.readPluginGit(project, options)).push).toBe("not-pushed");
}));

test("an ahead remote containing local HEAD is pushed; missing remote history remains unverified", () => fixture(async ({ root, project, bare, options }) => {
  expect(typeof api.readPluginGit).toBe("function");
  git(project, "push", "-u", "origin", "main");
  const other = join(root, "other"); git(root, "clone", "-b", "main", bare, other);
  git(other, "config", "user.name", "Other"); git(other, "config", "user.email", "other@example.test");
  git(other, "commit", "--allow-empty", "-m", "remote ahead"); git(other, "push");
  expect((await api.readPluginGit(project, options)).push).toBe("unverified");
  git(project, "fetch", "origin");
  expect((await api.readPluginGit(project, options)).push).toBe("pushed");
}));

test("missing Git and inaccessible remotes produce non-blocking finite states without credentials", () => fixture(async ({ project, options }) => {
  expect(typeof api.readPluginGit).toBe("function");
  expect(await api.readPluginGit(project, { ...options, gitCommand: "/missing/mothership/git" })).toMatchObject({ git: "not-installed", push: "unverified" });
  git(project, "remote", "set-url", "origin", "https://member:secret@127.0.0.1:1/private/repo.git?token=secret");
  const result = await api.readPluginGit(project, options);
  expect(result).toMatchObject({ git: "available", push: "unverified", repository: "https://127.0.0.1:1/private/repo.git" });
  expect(JSON.stringify(result)).not.toContain("secret");
}));

test("Git reads reject directories outside the allowed workbench roots", () => fixture(async ({ project, home }) => {
  expect(typeof api.readPluginGit).toBe("function");
  expect((await api.readPluginGit(project, { roots: [home], home })).git).toBe("unreadable");
}));

