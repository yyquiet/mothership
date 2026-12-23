import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath } from "node:fs/promises";
import { delimiter, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceRepository } from "@mothership/plugins/source-code";

const execute = promisify(execFile);
const inside = (root, path) => path === root || path.startsWith(root + sep);
// oxlint-disable-next-line no-control-regex -- 过滤 Git 输出中的控制字符。
const finite = (value, max) => value && value.length <= max && !/[\x00-\x1f\x7f]/.test(value) ? value : null;

/** Observes local Git and its chosen upstream without modifying refs or running interactive credential flows. */
export async function readPluginGit(directory, {
  roots, home, signal, gitCommand = "git", timeoutMs = 4000, remoteCache = new Map(),
} = {}) {
  const result = { repository: null, directory: null, commit: null, branch: null, remote: null,
    git: "unreadable", worktree: "unknown", push: "unverified", checkedAt: new Date().toISOString() };
  try {
    const path = await realpath(directory);
    const allowed = await Promise.all((roots ?? []).map(root => realpath(root).catch(() => resolve(root))));
    if (!allowed.some(root => inside(root, path))) return result;
    const env = { PATH: [home && resolve(home, ".local/bin"), home && resolve(home, "bin"), process.env.PATH].filter(Boolean).join(delimiter),
      HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "/bin/false",
      SSH_ASKPASS: "/bin/false", GCM_INTERACTIVE: "Never", GIT_SSH_COMMAND: "ssh -oBatchMode=yes -oConnectTimeout=3",
      // At an allowed root Git ignores a ceiling equal to the starting directory.
      // Stop at its parent so an enclosing repository is never mistaken for the member project.
      GIT_CEILING_DIRECTORIES: allowed.map(base => base === path ? resolve(base, "..") : base).join(delimiter), LC_ALL: "C" };
    const git = async (...args) => (await execute(gitCommand, ["--no-optional-locks", "-c", "core.fsmonitor=false",
      "-c", "core.hooksPath=/dev/null", "-c", "protocol.ext.allow=never", "-C", path, ...args],
      { env, signal, timeout: timeoutMs, maxBuffer: 128 * 1024 })).stdout.trim();
    let root;
    try { root = await realpath(await git("rev-parse", "--show-toplevel")); }
    catch (error) {
      result.git = error.code === "ENOENT" ? "not-installed" : /not a git repository/i.test(error.stderr ?? "") ? "not-repository" : "unreadable";
      return result;
    }
    if (!allowed.some(base => inside(base, root)) || !inside(root, path)) return result;
    result.git = "available";
    result.directory = relative(root, path).split(sep).join("/") || ".";
    result.commit = await git("rev-parse", "--verify", "HEAD").catch(() => null);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(result.commit ?? "")) result.commit = null;
    result.branch = finite(await git("symbolic-ref", "--quiet", "--short", "HEAD").catch(() => ""), 200);
    const status = await git("status", "--porcelain=v1", "-z", "--untracked-files=normal").catch(() => null);
    result.worktree = status === null ? "unknown" : status ? "dirty" : "clean";
    const remote = result.branch ? await git("config", "--get", "branch." + result.branch + ".remote").catch(() => "origin") : "origin";
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,99}$/.test(remote)) return result;
    const rawUrl = await git("remote", "get-url", remote).catch(() => null);
    if (!rawUrl) { result.push = "not-configured"; return result; }
    result.repository = sourceRepository(rawUrl);
    const merge = result.branch ? await git("config", "--get", "branch." + result.branch + ".merge").catch(() => "refs/heads/" + result.branch) : null;
    if (!merge || !/^refs\/heads\/[^\0-\x20~^:?*[\\]+$/.test(merge)) return result;
    result.remote = remote + "/" + merge.slice(11);
    if (!result.commit) return result;
    // Local bare remotes are useful too, but must remain inside this member's workbench.
    if (!result.repository) {
      let local;
      try {
        local = rawUrl.startsWith("file:") ? fileURLToPath(rawUrl) : !rawUrl.includes(":") ? resolve(root, rawUrl) : null;
        if (local) local = await realpath(local);
      } catch { local = null; }
      if (!local || !allowed.some(base => inside(base, local))) return result;
    }
    const key = JSON.stringify([root, result.commit, rawUrl, merge]);
    if (!remoteCache.has(key)) remoteCache.set(key, (async () => {
      const refs = await git("ls-remote", "--heads", "--", remote, merge);
      const sha = refs.split(/\r?\n/).map(line => line.split(/\s+/)).find(parts => parts[1] === merge)?.[0];
      if (!sha) return "not-pushed";
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) return "unverified";
      if (sha === result.commit) return "pushed";
      try { await git("cat-file", "-e", sha + "^{commit}"); } catch { return "unverified"; }
      try { await git("merge-base", "--is-ancestor", result.commit, sha); return "pushed"; }
      catch (error) { if (error.code !== 1) return "unverified"; }
      try { await git("merge-base", "--is-ancestor", sha, result.commit); return "not-pushed"; } catch {}
      return await git("rev-parse", "--is-shallow-repository") === "true" ? "unverified" : "not-pushed";
    })().catch(() => "unverified"));
    result.push = await remoteCache.get(key);
    return result;
  } catch { return result; }
}
