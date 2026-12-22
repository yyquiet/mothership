import { fork } from "node:child_process";
import { createServer } from "node:net";
import { dirname, delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { makePrivate } from "../instance/storage.mjs";

// Only this launch deadline can trigger a retry. Fetch timeouts and process exits cannot.
export class NativeReadyTimeout extends Error {}

function getPort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function exchange(origin, token, signal) {
  const url = new URL("/", origin);
  url.searchParams.set("token", token);
  const response = await fetch(url, { signal, redirect: "manual" });
  const header = response.headers.getSetCookie().find(value => value.startsWith("dsh-auth-"));
  await response.body?.cancel();
  if (response.status !== 303 || !header) throw new Error("DSH rejected the launch proof.");
  const seconds = Number(/;\s*max-age=(\d+)(?:;|$)/i.exec(header)?.[1]);
  const maxAge = Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : 86_400_000;
  return { cookie: header.split(";", 1)[0], maxAge };
}

/** Owns a native DSH subprocess, with a separate home, agents directory, and loopback port for each instance. */
export function runDsh({ path, projectDirectory, entry, overlay, environment, captureErrors, notification = () => {} }) {
  let child;
  let cycle;
  let target;
  let state = "starting";
  let exited;
  function report(next, diagnosticCode) {
    state = next;
    notification(state, diagnosticCode);
  }
  async function stop() {
    cycle?.abort();
    target = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const processExited = exited;
    const old = child;
    old.kill("SIGTERM");
    const kill = setTimeout(() => old.kill("SIGKILL"), 5000);
    try { await processExited; }
    finally { clearTimeout(kill); }
  }
  async function renewSession(origin, token, signal, session) {
    while (!signal.aborted) {
      const expiry = Date.now() + session.maxAge;
      const renewAt = expiry - Math.min(60_000, session.maxAge / 4);
      // Native DSH issues 30-day cookies; Node treats a timer beyond the signed 32-bit range as immediate.
      while (Date.now() < renewAt) {
        await sleep(Math.min(2_147_483_647, Math.max(500, renewAt - Date.now())), undefined, { signal });
      }
      while (!signal.aborted) {
        try {
          const fresh = await exchange(origin, token, AbortSignal.any([signal, AbortSignal.timeout(3000)]));
          signal.throwIfAborted();
          target = { origin, cookie: fresh.cookie };
          // The supervisor also needs a replacement cookie when readiness itself is unchanged.
          report("ready");
          session = fresh;
          break;
        } catch {
          if (!signal.aborted && Date.now() >= expiry && target) {
            target = undefined;
            report("failed", "NATIVE_SESSION_EXPIRED");
          }
          await sleep(1000, undefined, { signal });
        }
      }
    }
  }
  async function start({ readyMs = 60_000, phase = () => {}, native } = {}) {
    if (child || cycle && !cycle.signal.aborted) throw new Error("DSH is already starting or running.");
    const startup = new AbortController();
    cycle = startup;
    report("starting");
    try {
      const home = join(path, "home");
      const agents = join(path, "agents");
      await Promise.all([makePrivate(home), makePrivate(agents)]);
      const overlayPath = typeof overlay === "function" ? await overlay() : overlay;
      const port = await getPort();
      startup.signal.throwIfAborted();
      const origin = "http://127.0.0.1:" + port;
      const processHandle = fork(fileURLToPath(new URL("./native-entry.mjs", import.meta.url)), [entry, "web", ...(overlayPath ? ["--patch", overlayPath] : []),
        "--no-open", "--host", "127.0.0.1", "--port", String(port)], {
        env: { ...process.env, ...environment, DSH_HOME: home, DSH_AGENTS_HOME: agents,
          PATH: [dirname(process.execPath), join(dirname(entry), "..", "..", "..", ".bin"), process.env.PATH ?? ""].join(delimiter) },
        // Only inherit the fixed supervisor's private stderr pipe, never a user's terminal.
        cwd: projectDirectory, windowsHide: true, stdio: ["ignore", "pipe", captureErrors ? "inherit" : "ignore", "ipc"],
        // The first Linux session lock reads glibc from a Node report. Avoid blocking DSH on reverse DNS.
        execArgv: process.platform === "linux" ? ["--report-exclude-network"] : [],
      });
      child = processHandle;
      if (native) processHandle.once("exit", (exitCode, signal) => Object.assign(native, { exitCode, signal }));
      phase("listen");
      exited = new Promise((resolve) => {
        const finish = () => {
          if (child === processHandle) {
            startup.abort();
            child = undefined;
            target = undefined;
            report("failed", "NATIVE_PROCESS_EXITED");
          }
          resolve();
        };
        // A failed kill also emits "error". Only a failed spawn or actual exit
        // proves that this instance can safely start another native process.
        processHandle.on("error", () => { if (!processHandle.pid) finish(); });
        processHandle.once("exit", finish);
      });
      const ensureReady = new Promise((resolve, reject) => {
        const lines = createInterface({ input: processHandle.stdout });
        const deadline = AbortSignal.any([startup.signal, AbortSignal.timeout(readyMs)]);
        const failed = () => reject(startup.signal.aborted ?
          new Error("DSH startup ended before readiness.") : new NativeReadyTimeout());
        deadline.addEventListener("abort", failed, { once: true });
        let exchanging = false;
        lines.on("line", async line => {
          if (deadline.aborted || exchanging || !line.startsWith("dsh web: http")) return;
          let token;
          try {
            const url = new URL(line.slice("dsh web: ".length).trim());
            if ((url.origin !== origin && url.origin !== "http://localhost:" + port) || url.pathname !== "/") return;
            token = url.searchParams.get("token");
            if (!token) return;
          } catch { return; }
          exchanging = true;
          phase("authenticate");
          try {
            while (!deadline.aborted) {
              try {
                const session = await exchange(origin, token, AbortSignal.any([deadline, AbortSignal.timeout(3000)]));
                deadline.throwIfAborted();
                deadline.removeEventListener("abort", failed);
                target = { origin, cookie: session.cookie };
                void renewSession(origin, token, startup.signal, session).catch(() => {});
                resolve();
                return;
              } catch {
                await sleep(150, undefined, { signal: deadline });
              }
            }
          } catch { failed(); }
        });
      });
      await ensureReady;
      report("ready");
    } catch (error) {
      await stop();
      report("failed", "NATIVE_STARTUP_FAILED");
      throw error;
    }
  }
  return { start, stop, restart: async () => { await stop(); await start(); }, state: () => state, target: () => target };
}
