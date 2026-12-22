import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import type { BudgetPeriod } from "../../contracts";
import { modelMessages } from "../errors";
import { GatewayError } from "../gateway-types";

/** Separates model secrets from the session signing key while keeping ciphertext authenticated. */
export function modelSecrets(secret: string) {
  const key = createHash("sha256").update("mothership.models.v1\0" + secret).digest();
  return {
    /** Keeps the native LiteLLM key private so inference cannot bypass live ownership checks. */
    credential(nativeKey: string) {
      return "ms-model-v1-" + createHmac("sha256", key).update("runtime\0" + nativeKey).digest("base64url");
    },
    seal(value: string) {
      const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce);
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
    },
    open(value: string) {
      const [version, nonce, tag, data] = value.split(".");
      if (version !== "v1" || !nonce || !tag || !data) throw new GatewayError(503, "MODEL_CREDENTIAL_UNREADABLE");
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"));
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
      } catch { throw new GatewayError(503, "MODEL_CREDENTIAL_UNREADABLE"); }
    },
  };
}

/** Hashes an opaque bearer for indexed lookup; plaintext keys are never queried or logged. */
export const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Shanghai does not observe daylight saving; each budget starts at its local calendar month. */
export function budgetPeriod(now = new Date()): BudgetPeriod {
  const shifted = new Date(now.getTime() + 8 * 3600_000);
  const year = shifted.getUTCFullYear(), month = shifted.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1) - 8 * 3600_000).toISOString();
  const end = new Date(Date.UTC(year, month + 1, 1) - 8 * 3600_000).toISOString();
  return { start, end, nextResetAt: end, timeZone: "Asia/Shanghai" };
}

/** Parses inclusive local days without accepting JavaScript's invalid-date rollover. */
export function reportWindow(query: Record<string, string | undefined>, now = new Date()) {
  if (!query.period || query.period === "cycle") {
    const period = budgetPeriod(now);
    return { from: period.start, to: new Date(Math.min(now.getTime(), Date.parse(period.end))).toISOString() };
  }
  if (query.period !== "custom") throw new GatewayError(400, "MODEL_USAGE_PERIOD_INVALID");
  const day = (value: string | undefined) => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new GatewayError(400, "MODEL_USAGE_DATES_INVALID");
    const utc = new Date(value + "T00:00:00.000Z");
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== value) throw new GatewayError(400, "MODEL_USAGE_DATES_INVALID");
    return utc.getTime() - 8 * 3600_000;
  };
  const from = day(query.from), last = day(query.to);
  if (from > last || last > now.getTime()) throw new GatewayError(400, "MODEL_USAGE_RANGE_INVALID");
  return { from: new Date(from).toISOString(), to: new Date(Math.min(last + 24 * 3600_000, now.getTime())).toISOString() };
}

/** Rejects values that could turn a bounded allowance into an unlimited or non-finite budget. */
export function validMoney(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000_000) throw new GatewayError(422, "MODEL_AMOUNT_INVALID");
  return value;
}

/** Keeps noisy transport errors and upstream response bodies out of client-visible messages. */
export const syncMessage = () => modelMessages.MODEL_SYNC_FAILED;
