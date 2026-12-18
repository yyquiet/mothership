import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { constants } from "node:fs";
import { mkdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { forward, readUpdateBody, upgrade } from "./cloud-request.mjs";
import { createReleaseUpdate } from "./cloud-release-update.mjs";
import { prepareRuntime } from "./cloud-runtime.mjs";

/** Opens every direct directory without following links, then changes only the opened directory inodes. */
export async function prepareData(root, uid, gid) {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const handles = [];
  try {
    handles.push(await open(root, flags));
    for (const name of ["home", "workspace", "agents"]) {
      const path = join(root, name);
      try { await mkdir(path, { mode: 0o700 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      handles.push(await open(path, flags));
    }
    for (const handle of handles) await handle.chown(uid, gid);
  } finally {
    await Promise.all(handles.map(handle => handle.close()));
  }
}

async function releaseConfig() {
  const {
    MOTHERSHIP_DSH_RELEASE_ORIGIN: origin, MOTHERSHIP_DSH_INITIAL_RELEASE: initial,
    MOTHERSHIP_DSH_INSTANCE_ID: instanceId, MOTHERSHIP_RELAY_KEY: key,
  } = process.env;
  const { releaseInstance, releaseRoot } = await import("./cloud-release-install.mjs");
  const { startReleaseInstaller } = await import("./cloud-release-ipc.mjs");
  if (!origin || key?.length !== 43 || !instanceId || !releaseInstance.test(instanceId))
    throw new Error("Incomplete cloud DSH release configuration");
  const { version: dshVersion } = JSON.parse(await readFile(
    "/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json", "utf8"));
  const uid = 10001;
  await mkdir(releaseRoot, { mode: 0o755, recursive: true });
  const directory = await open(releaseRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.chown(uid, uid);
    await directory.chmod(0o755);
  } finally { await directory.close(); }
  return { key, initial, instanceId, dshVersion, installer: startReleaseInstaller({ uid, origin, dshVersion, instanceId, key }) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await prepareData("/data", 1000, 1000);
  process.setgroups([]);
  const release = await releaseConfig();
  process.setgid(1000);
  process.setuid(1000);
  process.env.HOME = "/data/home";
  process.chdir("/data/workspace");
  serve(release);
}

/** Older or unavailable Relays may omit sync. Never echo an arbitrary child diagnostic. */
export function relaySync(value) {
  return ["current", "pending", "disabled"].includes(value) ? value : "unknown";
}

/** Keep the authenticated control path available even when the downloaded runtime cannot load. */
function serve(config) {
  const address = Object.values(networkInterfaces()).flat().find(entry => entry?.family === "IPv4" && !entry.internal)?.address;
  if (!address) throw new Error("No sandbox IPv4 address");
  const expected = Buffer.from(config.key);
  function allowed(req) {
    const key = req.headers["x-mothership-relay-key"];
    return typeof key === "string" && Buffer.byteLength(key) === expected.length && timingSafeEqual(Buffer.from(key), expected);
  }
  const update = createReleaseUpdate(config, {
    prepare: prepareRuntime,
    report(code, operation) {
      console.error(JSON.stringify({ event: "dsh_runtime", instanceId: config.instanceId, code,
        requestId: operation?.requestId, phase: operation?.phase }));
    },
  });
  const server = createServer(async (req, res) => {
    const json = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    try {
      if (!allowed(req)) return res.writeHead(403).end();
      if (req.url === "/__mothership/ready") return res.writeHead(update.serving() ? 204 : 503).end();
      if (req.url === "/__mothership/diagnostic" && req.method === "GET") {
        const previous = update.serving();
        const sync = await previous?.sync().catch(() => "unknown");
        const runtimeUpdate = update.status();
        const dsh = runtimeUpdate.runningSha256 ? "ready" : update.active() ? "starting" : "failed";
        return json(200, { dsh, sync: previous === update.serving() ? relaySync(sync) : "unknown", runtimeUpdate });
      }
      if (req.url === "/__mothership/restart" && req.method === "POST")
        return res.writeHead(update.restart() ? 202 : 409).end();
      if (req.url === "/__mothership/dsh-update" && req.method === "POST") {
        const { status, body } = await update.apply(await readUpdateBody(req));
        return json(status, body);
      }
      const runtime = update.serving();
      if (!runtime) return res.writeHead(503).end();
      forward(runtime, req, res);
    } catch {
      if (res.headersSent) res.destroy(); else res.writeHead(502).end();
    }
  });
  server.on("upgrade", (req, socket, head) => {
    const runtime = update.serving();
    if (!runtime || !allowed(req) || !req.url?.startsWith("/api/remote.mux")) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    try { upgrade(runtime, req, socket, head); } catch { socket.destroy(); }
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => {
    server.close();
    try { await update.close(); } finally { process.exit(0); }
  });
  server.listen(3080, address, () => void update.boot());
}
