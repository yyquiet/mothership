import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { uuid, type ChallengeScope, type DeviceProof } from "../../contracts";
import { digest, publicKey, randomSecret, verifyDeviceSignature } from "../adapters/device-crypto";
import { repository } from "../repositories/workbenches";
import type { createBindingService } from "./binding";
import { WorkbenchError, type LocalBinding } from "./types";

type ChallengeRecord = {
  scope: ChallengeScope; nonce: string; expires: number; key?: Buffer; epoch?: string;
};

const invalid = () => new WorkbenchError(401, "INVALID_PROOF", "设备证明无效");
const busy = () => new WorkbenchError(503, "BUSY", "设备连接请求繁忙，请稍后再试");

/** Owns single-use proofs, control tickets and short-lived runtime grants. */
export function createDeviceAuth(db: PostgresJsDatabase, platformOrigin: string, binding: ReturnType<typeof createBindingService>) {
  const repo = repository(db);
  const challenges = new Map<string, ChallengeRecord>();
  const controls = new Map<string, { binding: LocalBinding; expires: number }>();
  const runtime = new Map<string, { binding: LocalBinding; expires: number }>();
  function prune(map: Map<string, { expires: number }>) {
    const now = Date.now();
    for (const [key, value] of map) if (value.expires <= now) map.delete(key);
  }
  const ref = (target: LocalBinding) => `local:${target.originId}:${target.credentialEpoch}`;
  function consume(proof: DeviceProof, purpose: ChallengeScope["purpose"]) {
    const entry = challenges.get(proof.challengeId);
    challenges.delete(proof.challengeId);
    if (!entry || entry.scope.purpose !== purpose || entry.expires <= Date.now() || !entry.key ||
      !verifyDeviceSignature(platformOrigin, entry.scope, entry.key, proof.challengeId, entry.nonce, proof.signature)) throw invalid();
    return { ...entry, key: entry.key };
  }
  async function bound(proof: DeviceProof, purpose: "control" | "runtime") {
    const entry = consume(proof, purpose);
    const row = await repo.find(entry.scope.workbenchId);
    if (!row || !("bindingGeneration" in entry.scope) || row.bindingGeneration !== entry.scope.bindingGeneration ||
        !row.devicePublicKey?.equals(entry.key) || row.credentialEpoch !== entry.epoch) throw invalid();
    const current = await binding.activeBinding(row);
    if (!current) throw new WorkbenchError(403, "ACCESS_REVOKED");
    return current;
  }
  const bearer = (request: Request) => /^Bearer ([A-Za-z0-9_.-]+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  function requestGrant(request: Request) {
    const token = bearer(request);
    if (!token?.startsWith("lwr1.")) return null;
    const record = runtime.get(digest(token));
    return record && record.expires > Date.now() ? record.binding : null;
  }
  return {
    async challenge(scope: ChallengeScope) {
      if (challenges.size >= 2048) {
        prune(challenges);
        if (challenges.size >= 2048) throw busy();
      }
      const row = await repo.find(scope.workbenchId);
      const key = "publicKey" in scope ? publicKey(scope.publicKey) :
        row?.bindingGeneration === scope.bindingGeneration ? row.devicePublicKey ?? undefined : undefined;
      const challengeId = crypto.randomUUID();
      const entry = { scope, key, epoch: row?.credentialEpoch, nonce: randomSecret(), expires: Date.now() + 60_000 };
      challenges.set(challengeId, entry);
      return { challengeId, nonce: entry.nonce, expiresAt: new Date(entry.expires).toISOString() };
    },
    async redeem(proof: DeviceProof, key: string, code: string) {
      const entry = consume(proof, "pair");
      if (!("redemptionId" in entry.scope) || entry.scope.redemptionId !== key) throw invalid();
      return binding.redeem(entry.scope, entry.key, code, entry.epoch);
    },
    async recover(proof: DeviceProof) {
      const entry = consume(proof, "recover");
      if (!("redemptionId" in entry.scope)) throw invalid();
      return binding.redeem(entry.scope, entry.key, undefined, entry.epoch);
    },
    async controlTicket(proof: DeviceProof) {
      const target = await bound(proof, "control");
      if (controls.size >= 1024) {
        prune(controls);
        if (controls.size >= 1024) throw busy();
      }
      const ticket = randomSecret();
      const expires = Date.now() + 30_000;
      controls.set(digest(ticket), { binding: target, expires });
      return { ticket, expiresAt: new Date(expires).toISOString() };
    },
    async authorizeControl(request: Request) {
      const token = bearer(request);
      if (!token || token.length !== 43) return null;
      const key = digest(token);
      const record = controls.get(key);
      controls.delete(key);
      return record && record.expires > Date.now() && await binding.bindingCurrent(record.binding) ? record.binding : null;
    },
    async runtimeToken(proof: DeviceProof) {
      const target = await bound(proof, "runtime");
      if (runtime.size >= 4096) {
        prune(runtime);
        if (runtime.size >= 4096) throw busy();
      }
      const accessToken = "lwr1." + randomSecret();
      const expires = Date.now() + 300_000;
      const grant = { binding: target, expires };
      runtime.set(digest(accessToken), grant);
      return { tokenType: "Bearer" as const, accessToken, instanceId: target.originId, expiresAt: new Date(expires).toISOString() };
    },
    requestGrant,
    reference(request: Request) {
      const target = requestGrant(request);
      return target ? ref(target) : null;
    },
    async scope(reference: string) {
      const [kind, originId, credentialEpoch, extra] = reference.split(":");
      if (kind !== "local" || extra !== undefined || !uuid.safeParse(originId).success || !uuid.safeParse(credentialEpoch).success) return null;
      const origin = await repo.origin(originId!);
      if (!origin?.workbenchId) return null;
      const row = await repo.find(origin.workbenchId);
      if (!row || row.credentialEpoch !== credentialEpoch || row.bindingGeneration !== origin.bindingGeneration) return null;
      const current = await binding.activeBinding(row);
      return current ? { organizationId: current.organizationId, memberId: current.memberId } : null;
    },
    async identity(request: Request) {
      const target = requestGrant(request);
      if (!target || !await binding.bindingCurrent(target)) return null;
      return target;
    },
    sweep() {
      prune(challenges);
      prune(controls);
      prune(runtime);
    },
    close() {
      challenges.clear();
      controls.clear();
      runtime.clear();
    },
  };
}
