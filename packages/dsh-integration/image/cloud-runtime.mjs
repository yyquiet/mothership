import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { releaseRoot } from "./cloud-release-install.mjs";

function signalGroup(pid, signal) {
  if (!pid) return;
  try { process.kill(-pid, signal); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
}

/** Verify that a stray native process cannot receive the next launch token exchange. */
async function checkPort(port = 3081) {
  const probe = createServer();
  try {
    probe.listen(port, "127.0.0.1");
    await once(probe, "listening");
  } finally { probe.close(); }
}

// A container PID 1 can leave orphan zombies visible to kill(0). Only live members can still own resources.
async function hasLiveMember(group) {
  if (!group) return false;
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const value = await readFile("/proc/" + name + "/stat", "utf8").catch(error => {
      if (error.code === "ENOENT" || error.code === "ESRCH") return "";
      throw error;
    });
    const [state, , pgid] = value.slice(value.lastIndexOf(")") + 2).split(" ");
    if (Number(pgid) === group && state !== "Z" && state !== "X") return true;
  }
  return false;
}

/** A detached process group lets Bootstrap reap native DSH even if Relay itself crashes. */
export async function prepareRuntime(digest, manifest) {
  const bundle = join(releaseRoot, digest);
  const relayKey = randomBytes(32).toString("base64url");
  const { MOTHERSHIP_RELAY_KEY, MOTHERSHIP_DSH_INSTANCE_ID, MOTHERSHIP_DSH_RELEASE_ORIGIN,
    MOTHERSHIP_DSH_INITIAL_RELEASE, ...env } = process.env;
  const scratch = await mkdtemp("/tmp/mothership-runtime-");
  const child = fork(join(bundle, "relay.mjs"), [], {
    detached: true, env, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  let gone = false;
  let stopping;
  let launched = false;
  let endpoint;
  const exited = new Promise(resolve => {
    const finish = () => {
      if (gone) return;
      gone = true;
      signalGroup(child.pid, "SIGKILL");
      void rm(scratch, { recursive: true, force: true }).catch(() => {});
      resolve();
    };
    child.once("error", finish).once("exit", finish);
  });

  async function command(value, phase, timeout) {
    if (gone) throw new Error("Runtime exited");
    const controller = new AbortController();
    const message = once(child, "message", { signal: controller.signal });
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      child.send(value, error => { if (error) controller.abort(); });
      const reply = await Promise.race([message, exited]);
      if (gone || reply?.[0]?.phase !== phase) throw new Error("Runtime startup failed");
      return reply[0];
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  async function terminate() {
    if (!gone) {
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(8000, null, { ref: false })]);
      if (!gone) {
        signalGroup(child.pid, "SIGKILL");
        await Promise.race([exited, sleep(2000, null, { ref: false })]);
      }
    }
    if (!gone) throw new Error("Runtime did not stop");
    const deadline = Date.now() + 2000;
    while (await hasLiveMember(child.pid)) {
      if (Date.now() >= deadline) throw new Error("Runtime group did not stop");
      await sleep(50);
    }
    if (launched) await checkPort();
    if (endpoint) await checkPort(Number(new URL(endpoint).port));
  }

  function stop() {
    return stopping ??= terminate().catch(() => {
      stopping = undefined;
      throw Object.assign(new Error("Runtime did not stop"), { code: "STOP_FAILED" });
    });
  }

  try {
    await command({ bundle, manifest, relayKey, scratch }, "prepared", 15_000);
  } catch (error) {
    await stop();
    throw error;
  }

  async function diagnostic(path) {
    return fetch(endpoint + path, { headers: { "X-Mothership-Relay-Key": relayKey },
      redirect: "error", signal: AbortSignal.timeout(1500) });
  }

  return {
    exited,
    live: () => Boolean(endpoint && !gone && !stopping),
    stop,
    get endpoint() { return endpoint; },
    relayKey,
    async start() {
      await checkPort();
      launched = true;
      const { port } = await command("start", "ready", 45_000);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid runtime endpoint");
      endpoint = "http://127.0.0.1:" + port;
      if ((await diagnostic("/__mothership/ready")).status !== 204) throw new Error("Relay unavailable");
    },
    async sync() {
      const result = await (await diagnostic("/__mothership/diagnostic")).json();
      return result.sync;
    },
  };
}
