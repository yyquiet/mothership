import type { CommonErrorCode } from "@mothership/api/contracts";
import type { DshState } from "../../contracts";

/** Verified device binding kept on the server. Compare both generation and epoch after awaits. */
export interface LocalBinding {
  workspaceId: string;
  workbenchName: string;
  organizationId: string;
  memberId: string;
  userId: string;
  membershipGeneration: string;
  bindingGeneration: number;
  originId: string;
  credentialEpoch: string;
}

/** Domain-owned reasons, normalized to upper snake case at the HTTP boundary. */
export const workbenchErrorCodes = [
  "WORKBENCH_UPSTREAM_AUTH_FAILED", "WORKBENCH_RESTART_REJECTED", "RESULT_UNKNOWN",
  "WORKBENCH_LOOKUP_FAILED", "WORKBENCH_MISSING", "WORKBENCH_HANDOFF_REQUIRED", "WORKBENCH_HANDOFF_EXPIRED", "WORKBENCH_PENDING_LIMIT",
  "ACCESS_REVOKED", "LOCAL_OPEN_UNAVAILABLE", "DEVICE_OFFLINE", "DSH_FAILED", "DSH_STARTING",
  "DSH_STATE", "GENERATION_CHANGED", "INVALID_PROOF",
  "PAIRING_CONSUMED", "PAIRING_EXPIRED", "PAIRING_REQUIRED", "PAIRING_STATE",
  "PAIRING_SUPERSEDED", "REDEMPTION_NOT_FOUND", "RESOURCE_REVOKED", "SOURCE_MISMATCH",
] as const;

/** Presence is independent of the health of the local DSH process. */
export interface ActiveDevice extends LocalBinding {
  connectionId: string;
  dshState: DshState | "unknown";
  launcherVersion?: string;
  runtimeApi?: 1;
  runtimeSigned?: boolean;
  /** Present after the fixed launcher negotiates direct access. Only a compatible live runtime supplies a port. */
  direct?: { port?: number; unavailable?: boolean };
  signal: AbortSignal;
  send(frame: string): void;
}

export class WorkbenchError extends Error {
  constructor(readonly status: number, readonly code: typeof workbenchErrorCodes[number] | CommonErrorCode, message: string = code) { super(message); }
}
