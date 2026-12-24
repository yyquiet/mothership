import { spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { errorText, LauncherError, statusText } from "../diagnostics.mjs";
import { text } from "../messages.mjs";
import { localCommand } from "../supervisor/local-control.mjs";
import { runtimeStartMs } from "../supervisor/startup-budget.mjs";
import { localStatusText } from "../supervisor/startup-log.mjs";
import { encoded, generation, PlatformError, uuid } from "../transport/platform.mjs";
import { configureAutostart } from "./autostart.mjs";
import { pair, readIdentity, resumeIdentity } from "./identity.mjs";
import { loginItem } from "./login-items.mjs";
import { acquireLock, readRecord, writePrivate } from "./storage.mjs";

/** Record only an installed release that this supervisor has actually brought online. */
export async function rememberLauncher({ root, path, program }, { instanceId }) {
  const releaseId = basename(dirname(dirname(program)));
  const directory = join(await realpath(root), "releases", releaseId);
  if (program !== join(directory, "src", "cli.mjs") ||
      !(await lstat(join(directory, ".installed"))).isFile()) return;
  const file = join(path, "launcher.json");
  const record = { format: 1, instanceId, executable: process.execPath, program, releaseId };
  const current = await readRecord(file).catch(() => null);
  if (current?.instanceId === instanceId && current.format === 1) {
    const prior = current.program === program ? current.previous : current;
    if (prior?.instanceId === instanceId && prior.program !== program) {
      record.previous = { format: 1, instanceId, executable: prior.executable, program: prior.program, releaseId: prior.releaseId };
    }
  }
  await writePrivate(file, record);
}

/** All mutating commands, including advanced commands, fail fast instead of queueing another toggle. */
export async function exclusive(path, task) {
  const release = await acquireLock(join(path, "run", "management.lock"));
  if (!release) throw new LauncherError("MANAGEMENT_BUSY");
  try { return await task(); }
  finally { await release(); }
}

async function running(path) {
  const result = await localCommand(join(path, "run", "control.json"), "status");
  if (result) return result;
  // A supervisor may still be starting or shutting down. Only an acquirable lock proves absence.
  if (await readRecord(join(path, "run", "supervisor.lock"))) {
    const release = await acquireLock(join(path, "run", "supervisor.lock"));
    if (!release) throw new LauncherError("MANAGEMENT_UNKNOWN");
    await release();
  }
  return null;
}

export async function awaitStop(path) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (!await localCommand(join(path, "run", "control.json"), "status") &&
        !await readRecord(join(path, "run", "supervisor.lock"))) return;
    await sleep(150);
  }
  throw new LauncherError("STOPPING");
}

async function stop(path, state) {
  if (!await localCommand(join(path, "run", "control.json"), "stop", state)) throw new LauncherError("MANAGEMENT_UNKNOWN");
  await awaitStop(path);
}

function matches(status, identity) {
  return status.instanceId === identity.instanceId && status.bindingGeneration === identity.bindingGeneration;
}

async function inspect(setup, identity) {
  const { root, path } = setup;
  const pending = await readRecord(join(path, "identity", "pending.json"));
  const binding = {
    instanceId: identity?.instanceId, pairing: identity?.pairingId, generation: identity?.bindingGeneration,
    redemptionId: uuid(pending?.redemptionId) ? pending.redemptionId : undefined,
    pending: uuid(pending?.pairingId) ? pending.pairingId : undefined,
  };
  if (!identity) return binding;
  const autostart = await loginItem({ ...setup, executable: process.execPath, instanceId: identity.instanceId })
    .enabled().catch(() => undefined);
  try {
    const state = await running(path);
    if (!state) return { ...binding, autostart, running: false, message: text("OFFLINE") };
    if (!matches(state, identity)) throw new LauncherError("BINDING");
    return { ...binding, autostart, running: true, connected: !!state.connected,
      dsh: ["starting", "ready", "failed"].includes(state.dshState) ? state.dshState : undefined,
      version: /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(state.launcherVersion) ? state.launcherVersion : undefined,
      message: await localStatusText(root, state) };
  } catch (error) { return { ...binding, autostart, message: errorText(error) }; }
}

// Unlike manual resume, local start must not submit a pending pairing or wait for the platform offline.
async function start({ root, program, platform, workbench, path }, identity, request) {
  const child = spawn(process.execPath, [program, "supervise", "--platform", platform, "--workbench", workbench,
    "--instance", identity.instanceId], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true });
  let revoked;
  let exited = false;
  child.on("error", () => { exited = true; });
  child.once("exit", () => { exited = true; });
  child.on("message", message => { if (message?.revoked && matches(message, identity)) revoked = message; });
  child.channel?.unref();
  child.unref();
  let deadline = performance.now() + (request.offline ? 10_000 : 50_000);
  const limit = deadline + 2 * runtimeStartMs;
  while (performance.now() < deadline) {
    const state = await localCommand(join(path, "run", "control.json"), "status");
    if (revoked || state?.revoked) return { ok: false, revoked: true, message: statusText(revoked ?? state) };
    if (exited) {
      if (await running(path)) throw new LauncherError("MANAGEMENT_UNKNOWN");
      return { ok: false, stopped: true, message: text("FAILURE") };
    }
    if (state) {
      if (!matches(state, identity) || state.pid !== child.pid || state.stopping) throw new LauncherError("MANAGEMENT_UNKNOWN");
      if (state.dshState === "failed") {
        const message = await localStatusText(root, state);
        if (request.operation === "restart") await stop(path, state);
        return { ok: false, stopped: request.operation === "restart", message };
      }
      if (state.connected && state.dshState === "ready" && !state.recordingLauncher) return { ready: true, message: text("READY") };
      if (request.offline && state.initialized) return { message: text("MANAGEMENT_WAITING") };
      if (state.runtimeStarting) deadline = Math.min(limit, Math.max(deadline, performance.now() + 10_000));
    }
    await sleep(200);
  }
  return { ok: false, message: text("UNCONFIRMED") };
}

async function change(setup, request) {
  const { path, platform, workbench, program } = setup;
  const { operation, expectedGeneration, project, pairing, expiresAt, code } = request;
  if (request.confirmedRelease !== undefined) {
    const record = await readRecord(join(path, "launcher.json")).catch(error => {
      if (!(error instanceof SyntaxError)) throw error;
      return null;
    });
    if ((record?.releaseId ?? null) !== request.confirmedRelease) throw new LauncherError("MANAGEMENT_CHANGED");
  }
  if (operation === "recover" && !request.offline) {
    try { await resumeIdentity(path, platform, workbench); }
    catch (error) {
      if (error instanceof PlatformError && error.status === 409 && error.code === "GENERATION_CHANGED")
        return { ok: false, staleReceipt: true, message: errorText(error) };
      if (!(error instanceof LauncherError && error.key === "PAIR_PENDING")) throw error;
    }
    return {};
  }
  if (operation === "pair" && !request.offline) {
    const pending = await readRecord(join(path, "identity", "pending.json"));
    const projectDirectory = pending?.pairingId === pairing ? pending.projectDirectory : project;
    if (!uuid(pairing) || !encoded(code, 32) || !(expectedGeneration === 0 || generation(expectedGeneration)) ||
        !isAbsolute(projectDirectory ?? "")) throw new LauncherError("PAIR_ARGS");
    if (!(Date.parse(expiresAt) > Date.now())) throw new LauncherError("PAIRING_EXPIRED");
    await pair({ root: setup.root, platform, workbench, pairing, code, projectDirectory,
      expectedGeneration, confirmedInstance: request.confirmedInstance, confirmedPending: request.confirmedPending,
      releaseId: basename(dirname(dirname(program))) });
    return {};
  }
  const identity = await readIdentity(path, platform, workbench);
  if (request.instanceId !== undefined && identity.instanceId !== request.instanceId) throw new LauncherError("BINDING");
  if (operation === "toggle" || operation === "answer") {
    if (operation === "answer" && typeof request.answer !== "boolean") throw new LauncherError("ARGUMENTS");
    const result = await configureAutostart({ ...setup, instanceId: identity.instanceId,
      toggle: operation === "toggle", ask: () => request.answer }, loginItem);
    return { message: result && text(result) };
  }
  if (!["start", "restart", "stop"].includes(operation)) throw new LauncherError("ACTION");
  const state = await running(path);
  if (state) {
    if (matches(state, identity)) {
      if (operation === "start") return { message: await localStatusText(setup.root, state) };
    } else {
      // A successful rebind can leave an older supervisor waiting for the network.
      // Never stop an unknown, same-generation or newer process on a stale observation.
      if (operation === "stop" || !uuid(state.instanceId) || state.instanceId === identity.instanceId ||
          !generation(state.bindingGeneration) || state.bindingGeneration >= identity.bindingGeneration ||
          !matches(identity, await readIdentity(path, platform, workbench))) throw new LauncherError("BINDING");
    }
    await stop(path, state);
  }
  if (operation === "stop") return { message: text(state ? "STOPPED" : "ALREADY_OFFLINE") };
  const result = await start(setup, identity, request);
  if (result.ready) {
    result.instanceId = identity.instanceId;
    result.ask = !(await readRecord(join(path, "autostart.json")))?.answered;
    if (!result.ask) {
      try { await configureAutostart({ ...setup, instanceId: identity.instanceId, ask: () => undefined }, loginItem); }
      catch (error) { result.message += "\n" + errorText(error); }
    }
  }
  return result;
}

/** One bounded JSON request on stdin. Only the pairing operation ever receives the code. */
export async function manage(setup) {
  try {
    let data = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      data += chunk;
      if (data.length > 65536) throw new LauncherError("ARGUMENTS");
    }
    const request = JSON.parse(data);
    if (typeof request?.offline !== "boolean") throw new LauncherError("ARGUMENTS");
    const { path, platform, workbench } = setup;
    const result = request.operation === "inspect" ?
      await inspect(setup, await readIdentity(path, platform, workbench).catch(() => null)) :
      await exclusive(path, () => change(setup, request));
    return { ok: true, ...result };
  } catch (error) { return { ok: false, message: errorText(error) }; }
}
