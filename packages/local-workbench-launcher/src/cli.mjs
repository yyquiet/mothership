import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { applicationRoot, instancePath, pair, readIdentity, resumeIdentity } from "./instance/identity.mjs";
import { readRecord } from "./instance/storage.mjs";
import { localCommand } from "./supervisor/local-control.mjs";
import { runtimeStartMs } from "./supervisor/startup-budget.mjs";
import { localStatusText } from "./supervisor/startup-log.mjs";
import { describe, errorText, LauncherError, statusText } from "./diagnostics.mjs";
import { text } from "./messages.mjs";
import { encoded } from "./transport/platform.mjs";

const program = fileURLToPath(import.meta.url);

/** Receives the short pairing code through standard input and never writes it to disk. */
async function readCode() {
  const signal = AbortSignal.timeout(1000);
  const input = createInterface({ input: process.stdin });
  try {
    const result = await once(input, "line", { signal }).then(([line]) => line).catch(() => undefined);
    if (result !== undefined && !encoded(result, 32)) throw new LauncherError("PAIR_CODE");
    return result;
  } finally { input.close(); }
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (!["pair", "resume", "status", "stop", "supervise", "self-check"].includes(action)) throw new LauncherError("ACTION");
  if (action === "self-check") {
    try { await import("./supervisor/run.mjs"); }
    catch { throw new LauncherError("SELF_CHECK"); }
    return;
  }
  let values;
  try {
    ({ values } = parseArgs({ args, strict: true, options: {
      platform: { type: "string" }, workbench: { type: "string" }, pairing: { type: "string" }, project: { type: "string" },
    } }));
  } catch { throw new LauncherError("ARGUMENTS"); }
  const root = applicationRoot();
  const { platform, workbench, pairing, project } = values;
  const path = instancePath(root, platform, workbench);
  const controlPath = join(path, "run", "control.json");
  const awaitStop = async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const status = await localCommand(controlPath, "status");
      const lock = await readRecord(join(path, "run", "supervisor.lock")).catch(() => null);
      if (!status && !lock) return;
      await sleep(150);
    }
    throw new LauncherError("STOPPING");
  };
  if (action === "status") {
    const status = await localCommand(controlPath, action);
    if (status) console.log(await localStatusText(root, status));
    else console.log(text(await readRecord(join(path, "config.json")) ? "OFFLINE" :
      await readRecord(join(path, "identity", "pending.json")) ? "WAITING" : "NOT_INSTALLED"));
    return;
  }
  if (action === "stop") {
    if (await localCommand(controlPath, action)) {
      await awaitStop();
      console.log(text("STOPPED"));
    }
    else console.log(text("ALREADY_OFFLINE"));
    return;
  }
  if (action === "supervise") {
    const { supervise } = await import("./supervisor/run.mjs");
    await supervise(path, await readIdentity(path, platform, workbench), root);
    return;
  }
  let desired;
  if (action === "pair") {
    const releaseId = dirname(dirname(program)).split(/[\\/]/).at(-1);
    desired = await pair({ root, platform, workbench, pairing, code: await readCode(),
      projectDirectory: resolve(project ?? process.cwd()), releaseId });
  } else desired = await resumeIdentity(path, platform, workbench);
  const matches = (status) => status.bindingGeneration === desired.bindingGeneration && status.instanceId === desired.instanceId;
  // Keep connection failures short. Only a live supervisor with a credential can
  // extend the wait, at most for the selected runtime and one offline rollback.
  let deadline = performance.now() + 50_000;
  const limit = deadline + 2 * runtimeStartMs;
  let spawnAfter = 0;
  let revoked;
  let lastStatus;
  let announced = false;
  while (performance.now() < deadline) {
    const status = await localCommand(controlPath, "status");
    if (revoked && matches(revoked)) return failure(statusText(revoked));
    if (!status && Date.now() >= spawnAfter) {
      const runner = spawn(process.execPath, [program, "supervise", "--platform", platform, "--workbench", workbench],
        { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true });
      runner.on("error", () => {});
      // A denial can close the listener between polls. The private channel only carries that terminal event.
      runner.on("message", message => { if (message?.revoked === true) revoked = message; });
      runner.channel?.unref();
      runner.unref();
      spawnAfter = Date.now() + 2000;
    }
    if (status && !matches(status)) {
      // A prior command can have activated a new key before its supervisor was stopped.
      desired = await readIdentity(path, platform, workbench);
      if (!matches(status)) {
        if (await localCommand(controlPath, "stop")) await awaitStop();
        continue;
      }
    }
    if (status) lastStatus = status;
    if (status?.runtimeStarting) {
      if (!announced) console.error(text("STARTING"));
      announced = true;
      deadline = Math.min(limit, Math.max(deadline, performance.now() + 10_000));
    }
    if (status?.revoked || (!status?.stopping && status?.dshState === "failed")) return failure(await localStatusText(root, status));
    if (status?.dshState === "ready" && status.connected) {
      console.log(text("CONNECTED"));
      return;
    }
    await sleep(350);
  }
  const detail = lastStatus?.controlError ?? lastStatus?.credentialError;
  failure([text("UNCONFIRMED"), detail && describe(detail)].filter(Boolean).join(" "));
}

function failure(message) {
  console.error(message);
  process.exitCode = 1;
}

try { await main(); }
catch (error) { failure(errorText(error)); }
