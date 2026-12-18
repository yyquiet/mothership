import { unlink } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { readRecord, writePrivate } from "../instance/storage.mjs";
import { encoded, PlatformError, proof } from "../transport/platform.mjs";

/** Start on the first authenticated connection and wake the same loop on each reconnect. */
export function createCredentialRenewal({ identity, call, path, signal, issued, revoked, failed }) {
  let task;
  let scheduled;
  let connection = 0;
  return {
    connected() {
      if (signal.aborted) return;
      // Wake a normal timer without bypassing backoff or starting a second renewal loop.
      connection++;
      scheduled?.abort();
      task ??= renew();
    },
    get done() { return task; },
  };

  async function renew() {
    let retry = 1000;
    while (!signal.aborted) {
      try {
        const deviceProof = await proof(identity.platformOrigin, call, "runtime", identity);
        // A grant requested before a reconnect may belong to a previous control process.
        const requestedOn = connection;
        const grant = await call("/runtime-tokens", deviceProof);
        if (requestedOn !== connection) continue;
        const expires = Date.parse(grant.expiresAt);
        if (grant.tokenType !== "Bearer" || grant.instanceId !== identity.instanceId ||
            !grant.accessToken?.startsWith("lwr1.") || !encoded(grant.accessToken.slice(5), 32) || !(expires > Date.now()))
          throw new Error("Invalid runtime credential.");
        signal.throwIfAborted();
        await writePrivate(path, { tokenType: grant.tokenType, accessToken: grant.accessToken,
          expiresAt: grant.expiresAt, instanceId: grant.instanceId });
        signal.throwIfAborted();
        if (requestedOn !== connection) continue;
        issued();
        retry = 1000;
        scheduled = new AbortController();
        await sleep(Math.max(1000, expires - Date.now() - 60_000), undefined,
          { signal: AbortSignal.any([signal, scheduled.signal]) }).catch(() => {});
        scheduled = undefined;
      } catch (error) {
        if (signal.aborted) break;
        if (error instanceof PlatformError && (error.status === 403 || error.code === "GENERATION_CHANGED")) {
          revoked(error);
          break;
        }
        failed?.(error);
        const token = await readRecord(path).catch(() => null);
        if (token && !(Date.parse(token.expiresAt) > Date.now())) await unlink(path).catch(() => {});
        await sleep(retry, undefined, { signal }).catch(() => {});
        retry = Math.min(30_000, retry * 2);
      }
    }
  }
}
