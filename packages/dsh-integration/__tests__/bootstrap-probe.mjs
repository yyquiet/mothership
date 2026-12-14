import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

// Exercise the actual image entrypoint with no runtime, even if an old image has the same tag and API label.
const address = Object.values(networkInterfaces()).flat().find(entry => entry?.family === "IPv4" && !entry.internal)?.address;
const key = randomBytes(32).toString("base64url");
const child = spawn(process.execPath, ["--disable-sigusr1", "/opt/mothership/bootstrap.mjs"], {
  env: { ...process.env, MOTHERSHIP_DSH_RELEASE_ORIGIN: "http://127.0.0.1:1", MOTHERSHIP_RELAY_KEY: key,
    MOTHERSHIP_DSH_INSTANCE_ID: randomUUID(), MOTHERSHIP_DSH_INITIAL_RELEASE: "{}" },
  stdio: "ignore",
});
try {
  const deadline = Date.now() + 8000;
  while (child.exitCode === null && Date.now() < deadline) {
    const status = await fetch("http://" + address + ":3080/__mothership/diagnostic", {
      headers: { "X-Mothership-Relay-Key": key }, signal: AbortSignal.timeout(500),
    }).then(response => response.json()).catch(() => null);
    if (status?.dsh === "failed" && status.runtimeUpdate?.bootstrapApi === 1 &&
        status.runtimeUpdate.lastError === "INTEGRITY_FAILED") break;
    if (status && status.dsh !== "starting") throw new Error("Missing runtime supervisor diagnostic");
    await sleep(100);
  }
  if (child.exitCode !== null || Date.now() >= deadline) throw new Error("Unreachable runtime supervisor");
} finally {
  child.kill("SIGKILL");
}
