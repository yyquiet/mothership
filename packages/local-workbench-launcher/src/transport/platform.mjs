import { createHash, createPrivateKey, sign } from "node:crypto";

export const devicePath = "/api/v1/local-workbenches";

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

// Also shipped in signed runtimes, which cannot import the fixed launcher's dictionaries.
export class DeviceProtocolError extends Error {
  constructor(key, message) {
    super(message);
    this.key = key;
  }
}

/** Accepts only an explicit canonical HTTP or HTTPS origin as the platform's identity. */
export function platformOrigin(value) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.href !== url.origin + "/" || value !== url.origin)
    throw new DeviceProtocolError("PLATFORM", "The platform must be a canonical HTTP or HTTPS origin.");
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
  constructor(status, code, requestId) {
    super("Platform request failed (" + status + ").");
    this.requestId = requestId;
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
    let response;
    try {
      response = await request(platform + devicePath + suffix, {
        method: "POST", body: JSON.stringify(body), headers, redirect: "error",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch (error) {
      signal?.throwIfAborted();
      throw new DeviceProtocolError(deadline.aborted || error?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK",
        "Device request failed.");
    }
    const value = await response.json().catch(() => null);
    const trace = response.headers.get("X-Request-Id");
    const traced = /^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") ?? "") &&
      typeof value?.requestId === "string" && value.requestId.trim().length > 0 &&
      !Object.hasOwn(value, "pagination") && (trace === null || trace === value.requestId);
    if (!response.ok) {
      // Preserve HTTP denials, but only a structured error can stop retries for an old generation.
      const error = value?.error;
      const valid = response.status >= 400 && traced && !Object.hasOwn(value, "data") && typeof error?.message === "string" &&
        error.message.trim() && typeof error.code === "string" && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(error.code);
      throw new PlatformError(response.status, valid ? error.code : undefined, valid ? value.requestId : undefined);
    }
    if (![200, 201, 202].includes(response.status) || !traced || Object.hasOwn(value, "error") ||
        !value.data || typeof value.data !== "object" || Array.isArray(value.data))
      throw new DeviceProtocolError("RESPONSE", "Invalid response from the platform.");
    return value.data;
  };
}

/** Obtains a fresh challenge and signs its exact purpose, origin, scope, nonce, and key fingerprint. */
export async function proof(platform, call, purpose, identity) {
  const pairScope = purpose === "pair" || purpose === "recover";
  const { workbenchId, pairingId, redemptionId, bindingGeneration, publicKey, privateKey } = identity;
  const challenge = await call("/challenges", pairScope ? { purpose, workbenchId, pairingId, redemptionId, publicKey } :
    { purpose, workbenchId, bindingGeneration });
  if (!uuid(challenge.challengeId) || !encoded(challenge.nonce, 32) || !(Date.parse(challenge.expiresAt) > Date.now()))
    throw new DeviceProtocolError("CHALLENGE", "Invalid device challenge.");
  const fingerprint = createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("base64url");
  const message = ["mothership-local-workbench-v1", platform, purpose, workbenchId, pairScope ? pairingId : "-",
    pairScope ? redemptionId : "-", pairScope ? "-" : bindingGeneration, fingerprint, challenge.challengeId, challenge.nonce].join("\n");
  const key = createPrivateKey({ key: Buffer.from(privateKey, "base64url"), format: "der", type: "pkcs8" });
  return { challengeId: challenge.challengeId, signature: sign(null, Buffer.from(message), key).toString("base64url") };
}
