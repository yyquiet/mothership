import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { unlink } from "node:fs/promises";
import { readRecord, writePrivate } from "../instance/storage.mjs";

function equal(left, right) {
  return typeof left === "string" && left.length === right.length && Buffer.byteLength(left) === right.length &&
    timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

/** Publishes an authenticated per-instance status and shutdown endpoint on a random loopback port. */
export async function startLocalControl({ path, status, stop }) {
  const secret = randomBytes(32).toString("base64url");
  const server = createServer((request, response) => {
    if (!equal(request.headers.authorization, "Bearer " + secret)) { response.writeHead(403).end(); return; }
    if (request.method === "GET" && request.url === "/status") {
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(status()));
      return;
    }
    if (request.method === "POST" && request.url === "/stop") {
      response.writeHead(204).end(() => stop());
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try { await writePrivate(path, { port: server.address().port, secret, startedAt: new Date().toISOString() }); }
  catch (error) { server.close(); throw error; }
  return async () => {
    await unlink(path).catch(() => {});
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  };
}

/** Finds the specific process by proving possession of its private rendezvous record. */
export async function localCommand(path, operation, expected) {
  const state = await readRecord(path);
  if (!state || !Number.isSafeInteger(state.port) || state.port < 1 || state.port > 65535 ||
      typeof state.secret !== "string" || !/^[\w-]{43}$/.test(state.secret)) return null;
  // Recheck the observed supervisor with the very same port and secret used to
  // stop it, even if another process publishes a new control.json in between.
  if (operation === "stop" && expected) {
    const current = await send(state, "status");
    if (!current || current.instanceId !== expected.instanceId || current.bindingGeneration !== expected.bindingGeneration ||
        current.pid !== expected.pid) return null;
  }
  return send(state, operation);
}

async function send(state, operation) {
  try {
    const response = await fetch("http://127.0.0.1:" + state.port + "/" + operation, {
      method: operation === "stop" ? "POST" : "GET", headers: { Authorization: "Bearer " + state.secret },
      redirect: "error", signal: AbortSignal.timeout(800),
    });
    if (response.status === 204 && operation === "stop") return true;
    if (response.status !== 200) return null;
    return await response.json();
  } catch { return null; }
}
