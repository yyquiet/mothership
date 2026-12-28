import type { Workspace } from "@mothership/sandboxes/web";
import { z } from "zod";

/** Validates canonical identifiers before passing them to PostgreSQL or a signing transcript. */
export const uuid = z.uuid().regex(/^[a-f0-9-]+$/);
export const targetOS = z.enum(["windows", "macos", "linux"]);
export type TargetOS = z.infer<typeof targetOS>;
export const pairingPurpose = z.enum(["initial", "rebind"]);
export type PairingPurpose = z.infer<typeof pairingPurpose>;
export const generation = z.number().int().min(0).max(2147483647);
export const dshState = z.enum(["starting", "ready", "failed"]);
export type DshState = z.infer<typeof dshState>;
export type WorkbenchAction = "open" | "openLocal" | "start" | "pair" | "resume" | "rebind" | "restart" | "update" | "remove";

/** Safe enrollment view. The raw code is only returned once in PairingIssuance. */
export type WorkbenchPairing = {
  id: string; purpose: PairingPurpose; targetOS: TargetOS; expectedGeneration: number;
  expiresAt: string; status: "issued" | "expired" | "superseded" | "redeemed";
};
export type LocalWorkbench = {
  id: string; name: string; source: "local"; targetOS: TargetOS; bindingGeneration: number;
  connectionState: "pending" | "offline" | "online"; dshState: DshState | "unknown";
  canToggleAutostart?: true; launcherUpdateAvailable?: true;
  /** Applies to pairing.targetOS in PairingIssuance, and to the workbench OS in the catalog. */
  canDownloadManager?: true;
  localOpenUnavailable?: "launcher" | "runtime" | "unavailable";
  lastSeenAt: string | null; pairing: WorkbenchPairing | null; allowedActions: WorkbenchAction[];
};
export type CloudWorkbench = { id: string; name: string; source: "cloud"; cloud: Workspace; allowedActions: WorkbenchAction[] };
export type WorkbenchItem = CloudWorkbench | LocalWorkbench;
export type PairingIssuance = { workbench: LocalWorkbench; pairing: WorkbenchPairing; code: string | null };
export type WorkbenchOperation = {
  id: string; workbenchId: string; kind: "restart"; bindingGeneration: number;
  status: "queued" | "dispatched" | "succeeded" | "failed" | "expired";
  createdAt: string; dispatchedAt: string | null; finishedAt: string | null; expiresAt: string; errorCode: string | null;
};
/** Device receipt matches an immutable origin and a stable member resource. */
export type BindingReceipt = { workbenchId: string; bindingGeneration: number; instanceId: string };

const b64 = (size: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${size}}$`));
export const deviceChallenge = z.union([
  z.strictObject({ purpose: z.enum(["pair", "recover"]), workbenchId: uuid, pairingId: uuid, redemptionId: uuid, publicKey: b64(59) }),
  z.strictObject({ purpose: z.enum(["control", "runtime"]), workbenchId: uuid, bindingGeneration: generation.min(1) }),
]);
export type ChallengeScope = z.infer<typeof deviceChallenge>;
export type PairScope = Extract<ChallengeScope, { pairingId: string }>;
export const deviceProof = z.strictObject({ challengeId: uuid, signature: b64(86) });
export const redeemProof = deviceProof.extend({ code: b64(43) });
export type DeviceProof = z.infer<typeof deviceProof>;
