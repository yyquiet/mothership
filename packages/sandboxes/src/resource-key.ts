import { createHmac, timingSafeEqual } from "node:crypto";

/** Makes a bearer credential that identifies one workspace instance. */
export function resourceKey(secret: string, instanceId: string) {
  const hash = createHmac("sha256", secret).update("mothership-resources:").update(instanceId).digest("base64url");
  return `${instanceId}.${hash}`;
}

/** Authenticates the credential before a workspace lookup; session validity is checked separately. */
export function credentialInstance(secret: string, bearer: string | null) {
  const value = bearer?.match(/^Bearer ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/);
  return value && timingSafeEqual(Buffer.from(value[0].slice(7)), Buffer.from(resourceKey(secret, value[1]!))) ? value[1]! : null;
}
