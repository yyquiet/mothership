import { fork } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readRecord } from "../instance/storage.mjs";
import { createRuntimeStore } from "../install/runtime-package.mjs";
import { sha256 } from "../install/runtime-format.mjs";
import { localUpdates } from "./updates.mjs";
import { startupReason } from "../diagnostics.mjs";
import { nativeReadyMs, runtimeStartMs } from "./startup-budget.mjs";
import { saveStartupLog } from "./startup-log.mjs";

const launcher = fileURLToPath(new URL("../../", import.meta.url));

// A legacy or incompatible runtime can still serve relay traffic.
function nativeTarget(message) {
  if (message.directApi !== 1 || message.state !== "ready") return;
  const { origin, cookie } = message.target ?? {};
  const port = typeof origin === "string" && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(origin)?.[1];
  if (!port || Number(port) > 65535 || typeof cookie !== "string" || cookie.length > 4096 ||
      !/^dsh-auth-[\w-]+=[\w.\-=]+$/.test(cookie)) return;
  return { origin, cookie };
}

/** Run each candidate in a separate process. A module-load failure cannot take down the update channel. */
function runtimeProcess(directory, configuration, signal, changed, onStartupFailure, logs) {
  const exited = Promise.withResolvers();
  let child;
  let ready = false;
  let target;
  let stopping;
  function send(message) {
    if (child?.connected) child.send(message, error => { if (error) child?.kill(); });
  }
  async function stop() {
    if (!child) return;
    ready = false;
    target = undefined;
    changed();
    send({ type: "stop" });
    const done = async ms => Promise.race([exited.promise.then(() => true), sleep(ms, false, { ref: false })]);
    if (!await done(6000)) {
      child?.kill("SIGKILL");
      if (!await done(1500)) throw Object.assign(new Error("Runtime did not exit"), { code: "STOP_FAILED" });
    }
  }
  const close = () => stopping ??= stop();
  async function start() {
    signal.throwIfAborted();
    onStartupFailure(undefined);
    const startup = Promise.withResolvers();
    const startedAt = new Date();
    let stderr = "";
    let result;
    let attempts;
    let worker;
    const collect = chunk => { stderr = (stderr + chunk).slice(-32_768); };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(runtimeStartMs)]);
    const fail = () => startup.reject(new Error("Runtime startup failed"));
    child = fork(join(directory, "src/supervisor/runtime.mjs"), [], {
      cwd: directory, windowsHide: true, stdio: ["ignore", "ignore", logs ? "pipe" : "ignore", "ipc"], execArgv: [],
    });
    const errors = child.stderr;
    errors?.setEncoding("utf8").on("data", collect);
    const finished = (exitCode, signal) => {
      worker = { exitCode, signal };
      ready = false;
      target = undefined;
      child = undefined;
      exited.resolve();
      fail();
      changed();
    };
    child.once("exit", finished);
    child.once("disconnect", () => {
      // An orphan can take time to stop its native process after the IPC pipe closes.
      if (!ready) return;
      ready = false;
      target = undefined;
      changed();
    });
    child.on("error", () => {
      if (!child?.pid) finished();
      else fail();
    });
    child.on("message", message => {
      if (stopping || !child?.connected || signal.aborted) return;
      ready = message?.state === "ready";
      target = ready ? nativeTarget(message) : undefined;
      if (ready) startup.resolve();
      if (message?.state === "failed") {
        result = startupReason(message.startupFailure);
        attempts = message.attempts;
        fail();
      }
      changed();
    });
    deadline.addEventListener("abort", fail, { once: true });
    try {
      send({ type: "start", directApi: 1, nativeReadyMs, startupLogApi: logs ? 1 : undefined, ...configuration });
      await startup.promise;
      signal.throwIfAborted();
    } catch (error) {
      // Exit and IPC can arrive before the last stderr bytes. An inherited pipe
      // can also outlive its owner, so never wait indefinitely for EOF.
      if (errors && !errors.readableEnded && !errors.destroyed && !deadline.aborted && !stopping) {
        await Promise.race([new Promise(resolve => errors.once("end", resolve)), sleep(150)]);
      }
      if (!signal.aborted && !stopping) {
        const file = logs && await saveStartupLog(logs, { startedAt, result, attempts, stderr, worker });
        onStartupFailure(result, file);
      }
      throw error;
    } finally {
      deadline.removeEventListener("abort", fail);
      errors?.off("data", collect).resume();
      stderr = "";
    }
  }
  return { directory, start, stop: close, exited: exited.promise, live: () => ready,
    target: () => target,
    open: message => { if (ready) send(message); },
    cancel: channelId => send({ type: "cancel", channelId }), reset: () => send({ type: "reset" }),
  };
}

/** Unsigned installations retain ordinary restart support without installing remote code. */
function fixedRuntime(prepare, changed) {
  let active;
  let starting = true;
  let closed = false;
  const state = () => starting ? "starting" : active?.live() ? "ready" : "failed";
  async function start() {
    starting = true;
    changed();
    try {
      await active?.stop();
      if (closed) return;
      active = prepare({ directory: launcher });
      await active.start();
    } catch (error) {
      await active?.stop();
      throw error;
    } finally { starting = false; changed(); }
  }
  return {
    start, state, restart: start, async stop() { closed = true; await active?.stop(); },
    target: () => !starting && !closed ? active?.target() : undefined,
    open: message => active?.open(message), cancel: id => active?.cancel(id), reset: () => active?.reset(),
    async command(action) {
      if (action === "diagnostic") return { status: 200, body: { dsh: state(), runtimeUpdate: null } };
      if (action !== "restart") return { status: 409, body: { code: "INCOMPATIBLE_BASE" } };
      if (starting || closed) return { status: 409, body: { code: "BUSY" } };
      void start().catch(() => {});
      return { status: 202, body: {} };
    },
  };
}

/** Keep private device keys and the long-lived control socket in the fixed supervisor. */
export async function createSupervisorRuntime({ path, identity, entry, signal, credentialFile, changed, logs, onStartupFailure = () => {} }) {
  const { instanceId, workbenchId, platformOrigin, projectDirectory } = identity;
  const config = { path, entry, credentialFile, projectDirectory, identity: { instanceId, workbenchId, platformOrigin } };
  const prepare = ({ directory }) => runtimeProcess(directory, config, signal, changed, onStartupFailure, logs);
  const base = await readRecord(join(launcher, "runtime-base.json"));
  if (!base) return fixedRuntime(prepare, changed);

  // The release builder copies the same engine used in the cloud into the immutable launcher.
  const { createRuntimeUpdate } = await import("../../runtime-update.mjs");
  const namespace = sha256([instanceId, base.release.keyId, base.release.baseSha256].join(":"));
  const root = join(path, "runtime", namespace);
  const store = createRuntimeStore({ base, platformOrigin, root, signal });
  return localUpdates({ createRuntimeUpdate, path: root, instanceId, base, store, prepare, changed });
}
