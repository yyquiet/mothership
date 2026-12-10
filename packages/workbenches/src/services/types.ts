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

/** Presence is independent of the health of the local DSH process. */
export interface ActiveDevice extends LocalBinding {
  connectionId: string;
  dshState: DshState | "unknown";
  signal: AbortSignal;
  send(frame: string): void;
}

export class WorkbenchError extends Error {
  constructor(readonly status: number, readonly code: string, message: string = code) { super(message); }
}
