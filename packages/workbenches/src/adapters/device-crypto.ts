import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import type { ChallengeScope } from "../../contracts";

const ed25519SpkiPrefix = Buffer.from("302a300506032b6570032100", "hex");

/** Rejects noncanonical public keys, even if OpenSSL would accept the DER. */
export function publicKey(encoded: string): Buffer | undefined {
  const der = Buffer.from(encoded, "base64url");
  if (der.length === 44 && der.toString("base64url") === encoded && der.subarray(0, 12).equals(ed25519SpkiPrefix)) return der;
}

/** Builds the exact signer transcript after device scope validation. */
export function verifyDeviceSignature(origin: string, scope: ChallengeScope, der: Buffer, challengeId: string, nonce: string, signature: string) {
  const fingerprint = digest(der);
  const data = ["mothership-local-workbench-v1", origin, scope.purpose, scope.workbenchId,
    "pairingId" in scope ? scope.pairingId : "-", "redemptionId" in scope ? scope.redemptionId : "-",
    "bindingGeneration" in scope ? String(scope.bindingGeneration) : "-", fingerprint, challengeId, nonce].join("\n");
  const decoded = Buffer.from(signature, "base64url");
  return decoded.toString("base64url") === signature &&
    verify(null, Buffer.from(data), createPublicKey({ key: der, format: "der", type: "spki" }), decoded);
}
export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("base64url");
export const randomSecret = () => randomBytes(32).toString("base64url");
