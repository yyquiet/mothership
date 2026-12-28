import { can } from "@mothership/authorization";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Actor, createIdentityModule, MemberLifecycle, WorkbenchLoginAnchor } from "@mothership/identity";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { BindingReceipt, LocalWorkbench, PairingIssuance, PairingPurpose, PairScope, TargetOS, WorkbenchPairing } from "../../contracts";
import { repository, type Enrollment, type Owner, type PairingRow } from "../repositories/workbenches";
import { operationRepository } from "../repositories/operations";
import { launcherFeatures, type LauncherRelease } from "./releases";
import type { createConnections } from "./connections";
import { WorkbenchError, type LocalBinding } from "./types";

export type Identity = Pick<ReturnType<typeof createIdentityModule>, "actorSession" | "membership" | "directory" | "lockActiveWorkbenchMember" | "lockWorkbenchMemberSession">;
export type MemberSession = { actor: Actor; anchor: WorkbenchLoginAnchor; owner: Owner };
export type IssueRequest = { purpose: PairingPurpose; targetOS: TargetOS; expectedGeneration: number; confirmRebind?: true };
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest();
const codeDigest = (value: string) => digest(Buffer.from(value, "base64url"));
const matches = (a: Buffer | null, b: Buffer) => !!a && a.length === b.length && timingSafeEqual(a, b);
const missing = () => new WorkbenchError(404, "NOT_FOUND", "工作台不存在");
const invalidProof = () => new WorkbenchError(401, "INVALID_PROOF", "设备证明无效");
const generationChanged = () => new WorkbenchError(409, "GENERATION_CHANGED", "工作台绑定已变更");
const denied = () => new WorkbenchError(403, "ACCESS_REVOKED", "无权访问此组织的工作台");

function pairingView(row: PairingRow): WorkbenchPairing {
  return { id: row.id, purpose: row.purpose, expectedGeneration: row.expectedGeneration, targetOS: row.targetOS,
    expiresAt: row.expiresAt.toISOString(), status: row.redeemedAt ? "redeemed" : row.supersededAt ? "superseded" : row.expiresAt.getTime() <= Date.now() ? "expired" : "issued" };
}

/** Called inside the enrollment transaction only for a permanent revocation. */
export type WorkspaceDeleted = (tx: PostgresJsDatabase,
  target: { organizationId: string; memberId: string; workspaceId: string }) => Promise<void>;

/** Records a revocation transaction and returns the previous epochs for post-commit disconnection. */
export async function planLocalStop(tx: PostgresJsDatabase, org: string, member: string | undefined, permanent: boolean,
  onWorkspaceDeleted?: WorkspaceDeleted) {
  const repo = repository(tx);
  const affected = await repo.lockEnrollments(org, member);
  for (const { id, memberId } of affected) {
    await repo.revoke(id, new Date(), permanent);
    if (permanent) await onWorkspaceDeleted?.(tx, { organizationId: org, memberId, workspaceId: id });
  }
  return affected.map(row => ({ workspaceId: row.id, credentialEpoch: row.credentialEpoch }));
}

export const planLocalMemberWorkbenches: MemberLifecycle = async (tx, org, member, action) => {
  await planLocalStop(tx, org, member, action !== "stop");
};

/** Holds membership locks ahead of enrollment locks, including before redeem or removal. */
export function createBindingService(db: PostgresJsDatabase, identity: Identity, connections: ReturnType<typeof createConnections>,
  onWorkspaceDeleted?: WorkspaceDeleted, runtimeEnabled = false, launcherRelease?: LauncherRelease) {
  const repo = repository(db);
  async function member(actor: Actor, organizationId: string): Promise<Owner> {
    const current = await identity.membership(organizationId, actor.userId);
    if (!current || !can(current, "workbench.manage", { ownerMemberId: current.id })) throw denied();
    return { organizationId, memberId: current.id, membershipGeneration: current.generation };
  }
  async function lockMember(tx: PostgresJsDatabase, session: MemberSession) {
    if (!await identity.lockWorkbenchMemberSession(tx, session.anchor, { ...session.owner, userId: session.actor.userId }, "workbench.manage")) throw denied();
  }
  async function view(row: Enrollment, connection = db, managerOS = row.boundOS ?? row.targetOS): Promise<LocalWorkbench> {
    const pending = row.bindingGeneration === 0;
    const challenger = await repository(connection).newestPairing(row.id);
    const current = connections.current(row.id);
    const device = current?.credentialEpoch === row.credentialEpoch ? current : null;
    const state = device?.dshState ?? "unknown";
    let localOpenUnavailable: LocalWorkbench["localOpenUnavailable"];
    if (state === "ready" && !device?.direct?.port) {
      if (!device?.direct) localOpenUnavailable = "launcher";
      else localOpenUnavailable = device.direct.unavailable ? "unavailable" : "runtime";
    }
    return {
      id: row.id, name: row.name, source: "local", targetOS: row.boundOS ?? row.targetOS, bindingGeneration: row.bindingGeneration,
      connectionState: pending ? "pending" : device ? "online" : "offline", dshState: state,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null, pairing: challenger ? pairingView(challenger) : null,
      ...(launcherRelease?.management && launcherRelease.systems.includes(managerOS) && { canDownloadManager: true }),
      ...(!pending && launcherFeatures(launcherRelease, row.boundOS ?? row.targetOS, device?.launcherVersion)),
      ...(localOpenUnavailable && { localOpenUnavailable }),
      allowedActions: ["remove", pending ? "pair" : "rebind", ...(!pending && !device ? ["resume" as const] : []),
        ...(runtimeEnabled && device?.runtimeApi === 1 && device.runtimeSigned !== false ? ["update" as const] : []),
        ...(state === "ready" && device?.direct?.port ? ["openLocal" as const] : []),
        ...(state === "ready" ? ["open" as const] : state === "failed" ? ["restart" as const] : [])],
    };
  }
  async function issuance(tx: PostgresJsDatabase, row: Enrollment, pairing: PairingRow, code: string | null): Promise<PairingIssuance> {
    // A replacement may target a different OS while the current device remains bound.
    return { workbench: await view(row, tx, pairing.targetOS), pairing: pairingView(pairing), code };
  }
  async function issue(tx: PostgresJsDatabase, row: Enrollment, request: IssueRequest, issueKey: string | null) {
    const code = randomBytes(32).toString("base64url");
    const issuedAt = new Date();
    const pairing = await repository(tx).issue({
      workbenchId: row.id, issueKey, purpose: request.purpose, targetOS: request.targetOS,
      expectedGeneration: request.expectedGeneration, codeHash: codeDigest(code), issuedAt, expiresAt: new Date(issuedAt.getTime() + 900_000),
    });
    return issuance(tx, row, pairing, code);
  }
  async function getOwned(tx: PostgresJsDatabase, owner: Owner, id: string, lock = false, revoked = false) {
    const row = await repository(tx).find(id, owner, lock);
    if (!row || (!revoked && row.revokedAt)) throw missing();
    return row;
  }
  async function activeBinding(row: Enrollment, tx = db): Promise<LocalBinding | null> {
    if (row.revokedAt || !row.devicePublicKey) return null;
    const [identityRow, origin] = await Promise.all([identity.directory.member(row, tx), repository(tx).activeOrigin(row.id, row.bindingGeneration)]);
    if (!origin || identityRow?.generation !== row.membershipGeneration ||
      !can(identityRow, "workbench.manage", { organizationId: row.organizationId, memberId: row.memberId, ownerMemberId: row.memberId })) return null;
    return { workspaceId: row.id, workbenchName: row.name, organizationId: row.organizationId, memberId: row.memberId, userId: identityRow.userId,
      membershipGeneration: row.membershipGeneration, bindingGeneration: row.bindingGeneration, originId: origin.id, credentialEpoch: row.credentialEpoch };
  }
  async function redeem(scope: PairScope, pub: Buffer, code?: string, issuedEpoch?: string): Promise<BindingReceipt> {
    const fingerprint = digest(pub);
    const noReceipt = () => new WorkbenchError(404, "REDEMPTION_NOT_FOUND");
    const [initial, saved] = await Promise.all([repo.find(scope.workbenchId), repo.pairById(scope.workbenchId, scope.pairingId)]);
    if (code === undefined) {
      if (!initial || !saved?.redeemedAt || saved.redemptionId !== scope.redemptionId || !matches(saved.keyFingerprint, fingerprint)) throw noReceipt();
    } else if (!initial || !saved || !matches(saved.codeHash, codeDigest(code))) throw invalidProof();
    if (initial.credentialEpoch !== issuedEpoch) throw denied();
    const current = await identity.directory.member(initial);
    if (current?.generation !== initial.membershipGeneration ||
      !can(current, "workbench.manage", { organizationId: initial.organizationId, memberId: initial.memberId, ownerMemberId: initial.memberId })) throw denied();
    const result = await db.transaction(async tx => {
      if (!await identity.lockActiveWorkbenchMember(tx, { ...initial, userId: current.userId }, "workbench.manage")) throw denied();
      const locked = repository(tx);
      const row = await locked.find(scope.workbenchId, undefined, true);
      if (!row || row.revokedAt) throw denied();
      const pairing = await locked.pairById(row.id, scope.pairingId);
      if (!pairing) throw (code === undefined ? new WorkbenchError(404, "REDEMPTION_NOT_FOUND") : invalidProof());
      if (row.credentialEpoch !== initial.credentialEpoch && !pairing.redeemedAt) throw denied();
      const at = new Date();
      if (code !== undefined && !matches(pairing.codeHash, codeDigest(code))) throw invalidProof();
      if (pairing.redeemedAt && pairing.redemptionId === scope.redemptionId && matches(pairing.keyFingerprint, fingerprint)) {
        if (row.bindingGeneration !== pairing.expectedGeneration + 1) throw generationChanged();
        if (code && at >= pairing.expiresAt) throw new WorkbenchError(410, "PAIRING_EXPIRED");
        const origin = await locked.activeOrigin(row.id, row.bindingGeneration);
        if (!origin) throw generationChanged();
        return { receipt: { workbenchId: row.id, bindingGeneration: row.bindingGeneration, instanceId: origin.id } };
      }
      if (code === undefined) throw noReceipt();
      if (pairing.redeemedAt) throw new WorkbenchError(409, "PAIRING_CONSUMED");
      if (pairing.supersededAt) throw new WorkbenchError(410, "PAIRING_SUPERSEDED");
      if (at >= pairing.expiresAt) throw new WorkbenchError(410, "PAIRING_EXPIRED");
      if (row.bindingGeneration !== pairing.expectedGeneration) throw generationChanged();
      await locked.retire(row.id, at);
      await locked.consume(pairing.id, at, scope.redemptionId, fingerprint);
      const origin = await locked.bind(row, pairing, pub, at);
      await operationRepository(tx).failBinding(row.id, at);
      return { receipt: { workbenchId: row.id, bindingGeneration: origin.bindingGeneration, instanceId: origin.id },
        replaced: { workspaceId: row.id, credentialEpoch: row.credentialEpoch } };
    });
    if (result.replaced) connections.revoke(result.replaced);
    return result.receipt;
  }
  async function lockBinding(tx: PostgresJsDatabase, binding: LocalBinding) {
    const row = await repository(tx).find(binding.workspaceId, binding, true);
    if (!row || row.credentialEpoch !== binding.credentialEpoch || row.bindingGeneration !== binding.bindingGeneration) return false;
    return !row.revokedAt && (await repository(tx).activeOrigin(row.id, row.bindingGeneration))?.id === binding.originId;
  }
  return {
    member, lockMember, getOwned, view, redeem, activeBinding,
    async bindingCurrent(binding: LocalBinding) {
      const row = await repo.find(binding.workspaceId);
      if (!row || row.credentialEpoch !== binding.credentialEpoch || row.bindingGeneration !== binding.bindingGeneration) return false;
      return (await activeBinding(row))?.originId === binding.originId;
    },
    async lockLocalTarget(tx: PostgresJsDatabase, binding: LocalBinding) {
      if (!await identity.lockActiveWorkbenchMember(tx, binding, "workbench.manage")) return false;
      return lockBinding(tx, binding);
    },
    /** Hold the exact login and enrollment through the synchronous socket send, never through a device round trip. */
    async authorizeRuntime(binding: LocalBinding, anchor: WorkbenchLoginAnchor, dispatch?: (expiresAt?: Date) => void) {
      return db.transaction(async tx => {
        const expiresAt = await identity.lockWorkbenchMemberSession(tx, anchor, binding, "workbench.manage");
        if (!expiresAt || !await lockBinding(tx, binding) || expiresAt <= new Date()) return false;
        dispatch?.(expiresAt);
        return true;
      });
    },
    async create(session: MemberSession, key: string, name: string, targetOS: TargetOS): Promise<{ item: PairingIssuance; created: boolean }> {
      return db.transaction(async tx => {
        await lockMember(tx, session);
        const locked = repository(tx);
        const requestHash = digest(JSON.stringify([name, targetOS]));
        const row = await locked.insert({ ...session.owner, createKey: key, createRequestHash: requestHash, name, targetOS });
        if (row) return { item: await issue(tx, row, { purpose: "initial", targetOS, expectedGeneration: 0 }, null), created: true };
        const original = await locked.findCreation(session.owner, key);
        if (!original || !matches(original.createRequestHash, requestHash)) throw new WorkbenchError(409, "IDEMPOTENCY_CONFLICT");
        if (original.revokedAt) throw new WorkbenchError(410, "RESOURCE_REVOKED");
        const pairing = await locked.pairForIssue(original.id, null);
        if (!pairing) throw Error("Missing creation pairing");
        return { item: await issuance(tx, original, pairing, null), created: false };
      });
    },
    async reissue(session: MemberSession, id: string, key: string, request: IssueRequest): Promise<{ item: PairingIssuance; created: boolean }> {
      return db.transaction(async tx => {
        await lockMember(tx, session);
        const row = await getOwned(tx, session.owner, id, true);
        const locked = repository(tx);
        const previous = await locked.pairForIssue(id, key);
        if (previous) {
          if (previous.purpose !== request.purpose || previous.expectedGeneration !== request.expectedGeneration || previous.targetOS !== request.targetOS)
            throw new WorkbenchError(409, "IDEMPOTENCY_CONFLICT");
          return { item: await issuance(tx, row, previous, null), created: false };
        }
        if (row.bindingGeneration !== request.expectedGeneration) throw generationChanged();
        if ((request.purpose === "initial") !== (row.bindingGeneration === 0)) throw new WorkbenchError(409, "PAIRING_STATE");
        await locked.supersede(id, new Date());
        return { item: await issue(tx, row, request, key), created: true };
      });
    },
    async remove(session: MemberSession, id: string) {
      const previous = await db.transaction(async tx => {
        await lockMember(tx, session);
        const row = await getOwned(tx, session.owner, id, true, true);
        if (!row.revokedAt) {
          await repository(tx).revoke(row.id, new Date(), true);
          await onWorkspaceDeleted?.(tx, { organizationId: row.organizationId, memberId: row.memberId, workspaceId: id });
        }
        return { workspaceId: row.id, credentialEpoch: row.credentialEpoch };
      });
      connections.revoke(previous);
    },
  };
}
