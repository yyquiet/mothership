import { createHmac } from "node:crypto";

/** Derives a per-instance key without sending the platform secret to a workspace. */
export function relayKey(secret: string, instanceId: string) {
  return createHmac("sha256", secret).update("mothership-relay:").update(instanceId).digest("base64url");
}
