import { createHash, createPrivateKey, sign } from "node:crypto";

export const devicePath = "/api/local-workbenches/v1";

/** Matches the lowercase canonical UUID wire format. */
export const uuid = (value) => typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

/** Validates canonical fixed-size base64url values without accepting discarded padding bits. */
export function encoded(value, length) {
  return typeof value === "string" && value.length === Math.ceil(length * 4 / 3) &&
    Buffer.from(value, "base64url").toString("base64url") === value;
}

/** Applies the server wire protocol's bounded generation range. */
export const generation = (value) => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;

/** Accepts only an explicit canonical HTTP or HTTPS origin as the platform's identity. */
export function platformOrigin(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.href !== url.origin + "/" || value !== url.origin)
    throw new Error("The platform must be a canonical HTTP or HTTPS origin.");
  return url.origin;
}

/** Preserves the configured transport when opening device channels. */
export function platformSocketUrl(platform, path) {
  const url = new URL(path, platform);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url;
}

/** Preserves the device API's status and machine-readable error for recovery and revocation. */
export class PlatformError extends Error {
  constructor(status, code) {
    super("Platform request failed (" + status + (code ? ", " + code : "") + ").");
    this.status = status;
    this.code = code;
  }
}

/** Makes device-only platform calls without following redirects with proofs or pairing codes. */
export function platformClient(platform, request = fetch, signal) {
  return async (suffix, body, key) => {
    const headers = { "Content-Type": "application/json" };
    if (key) headers["Idempotency-Key"] = key;
    const deadline = AbortSignal.timeout(10_000);
    const response = await request(platform + devicePath + suffix, {
      method: "POST", body: JSON.stringify(body), headers, redirect: "error",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) throw new PlatformError(response.status, /^[A-Z_]{1,50}$/.test(value?.code) ? value.code : undefined);
    if (!value || typeof value !== "object") throw new Error("Invalid response from the platform.");
    return value;
  };
}

/** Obtains a fresh challenge and signs its exact purpose, origin, scope, nonce, and key fingerprint. */
export async function proof(platform, call, purpose, identity) {
  const pairScope = purpose === "pair" || purpose === "recover";
  const { workbenchId, pairingId, redemptionId, bindingGeneration, publicKey, privateKey } = identity;
  const challenge = await call("/challenges", pairScope ? { purpose, workbenchId, pairingId, redemptionId, publicKey } :
    { purpose, workbenchId, bindingGeneration });
  if (!uuid(challenge.challengeId) || !encoded(challenge.nonce, 32) || !(Date.parse(challenge.expiresAt) > Date.now()))
    throw new Error("Invalid device challenge.");
  const fingerprint = createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("base64url");
  const message = ["mothership-local-workbench-v1", platform, purpose, workbenchId, pairScope ? pairingId : "-",
    pairScope ? redemptionId : "-", pairScope ? "-" : bindingGeneration, fingerprint, challenge.challengeId, challenge.nonce].join("\n");
  const key = createPrivateKey({ key: Buffer.from(privateKey, "base64url"), format: "der", type: "pkcs8" });
  return { challengeId: challenge.challengeId, signature: sign(null, Buffer.from(message), key).toString("base64url") };
}
