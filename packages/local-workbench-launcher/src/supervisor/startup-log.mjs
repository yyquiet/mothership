import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { constants, release } from "node:os";
import { join } from "node:path";
import { startupReason, statusText } from "../diagnostics.mjs";
import { nativeReadyMs } from "./startup-budget.mjs";
import { text } from "../messages.mjs";

const filename = /^startup-\d{8}-\d{9}-[a-f0-9]{8}\.log$/;
const phases = ["prepare", "listen", "authenticate", "extensions", "resources"];
const knownSources = new Set(["native-entry.mjs", "runtime.mjs", "dsh.mjs", "bin.js", "index.js", "host.mjs",
  "net", "task_queues", "events", "loader", "module_job", "timers", "process", "fs", "http", "stream"]);
const causes = /\b(?:EADDRINUSE|EADDRNOTAVAIL|EACCES|ENOENT|EPERM|ENOSPC|EMFILE|ENOMEM|ENOTDIR|EEXIST|ETIMEDOUT|ECONNREFUSED|ECONNRESET|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|ERR_INVALID_ARG_TYPE|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_REQUIRE_ESM)\b/g;
const descriptions = ["address already in use", "permission denied", "access denied", "operation not permitted",
  "no such file or directory", "Cannot find module", "Cannot find package", "Cannot read properties of undefined",
  "Cannot read properties of null", "Unexpected token", "Invalid or unexpected token", "is not a function",
  "Maximum call stack size exceeded", "JavaScript heap out of memory", "fetch failed"];

// Reconstruct useful parts of Node errors. Even the first line may contain an entire
// environment, a signed URL or a plugin's configuration. Never copy an arbitrary line.
function safeTrace(stderr) {
  const trace = [];
  for (const line of stderr.split(/\r?\n/)) {
    if (trace.length >= 40) break;
    const kind = /^\s*((?:Type|Syntax|Range|Reference|Aggregate|Startup|URI|Eval)?Error)\b/.exec(line)?.[1];
    const codes = line.match(causes);
    const detail = descriptions.find(value => line.includes(value));
    if (kind || codes || detail) {
      const summary = [kind, ...new Set(codes), detail].filter(Boolean).join(" ");
      if (!trace.includes(summary)) trace.push(summary);
    }
    if (!/^\s+at /.test(line) || /[?#]|https?:\/\//i.test(line)) continue;
    // Drop function names, paths, query strings, arguments and eval source.
    const frame = /(?:[\\/]|node:)([a-z][a-z0-9-]{0,40}\.[cm]?js|[a-z_]{1,32}):(\d{1,7}):(\d{1,6})\)?$/.exec(line);
    if (frame) {
      const source = knownSources.has(frame[1]) ? frame[1] : "<script>";
      trace.push("  at " + source + ":" + frame[2] + ":" + frame[3]);
    }
  }
  return trace.join("\r\n") || (stderr ? "(no shareable error details)" : "(no stderr output)");
}

function processExit({ exitCode, signal } = {}) {
  if (Number.isSafeInteger(exitCode)) return "exitCode=" + exitCode;
  if (typeof signal === "string" && Object.hasOwn(constants.signals, signal)) return "signal=" + signal;
  return "exitCode=unknown";
}

function render({ version, dependencies }, { startedAt, result, attempts, stderr, worker }) {
  const lines = [
    "Mothership local workspace | startup failure",
    "Started: " + (startedAt ?? new Date()).toISOString() + " | Failed: " + new Date().toISOString(),
    "System: " + process.platform + " " + release() + " (" + process.arch + ")",
    "Launcher: " + version + " | Node.js: " + process.version + " | DSH: " + dependencies["@deepseek-ai/dsh"],
    "Result: " + (startupReason(result) ?? "START_FAILED"),
  ];
  if (Array.isArray(attempts)) {
    lines.push("Native readiness timeout: " + nativeReadyMs + "ms per attempt");
    for (const [index, attempt] of attempts.slice(0, 2).entries()) {
      const timings = phases.flatMap(key => {
        const ms = attempt?.durationsMs?.[key];
        return Number.isSafeInteger(ms) && ms >= 0 ? [key + "=" + ms + "ms"] : [];
      });
      lines.push("", "Attempt " + (index + 1) + " | " + (startupReason(attempt?.result) ?? "START_FAILED"),
        timings.join(" | "), "DSH: " + processExit(attempt?.native));
    }
  }
  if (worker) lines.push("Runtime: " + processExit(worker));
  lines.push("", "Startup stderr (sanitized)", safeTrace(stderr ?? ""), "");
  return lines.join("\r\n");
}

/** Best effort. Only the generated filename can cross local control, never the report. */
export async function saveStartupLog({ root, metadata }, failure) {
  const directory = join(root, "Logs");
  const stamp = new Date().toISOString().replace(/[-:.Z]/g, "").replace("T", "-");
  const name = "startup-" + stamp + "-" + randomBytes(4).toString("hex") + ".log";
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) return;
    await writeFile(join(directory, name), render(metadata, failure), { flag: "wx", mode: 0o600 });
  } catch { return; }
  // Never rotate native DSH logs or unrelated files. Cleanup cannot change startup status.
  const files = await readdir(directory).catch(() => []);
  const older = files.filter(file => filename.test(file) && file !== name).sort().reverse().slice(9);
  for (const file of older) await unlink(join(directory, file)).catch(() => {});
  return name;
}

/** Resolve only this launcher's own regular files, including when querying an older supervisor. */
export async function localStatusText(root, status, lang) {
  const summary = statusText(status, lang);
  const name = status.startupLog;
  if (status.revoked || status.stopping || status.dshState !== "failed" ||
      // oxlint-disable-next-line no-control-regex -- 防止本地路径把换行等控制字符写入报告。
      typeof name !== "string" || !filename.test(name) || /[\x00-\x1f\x7f]/.test(root)) return summary;
  const path = join(root, "Logs", name);
  if (!(await lstat(path).catch(() => null))?.isFile()) return summary;
  return summary + "\n\n" + text("STARTUP_LOG", lang) + "\n" + path;
}
