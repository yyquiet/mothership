import { type ExportRow } from "../repositories/app-exports";
import { handoff } from "./export-access";
import { liveReaders } from "./export-download";
import { exportLimits } from "./export-input";
import type { exportRuntime } from "./export-runtime";
import { active, finish, leased, objectPrefix, partKey, release, type ExportState } from "./export-state";

const leaseMs = 60_000;

/** Claim a single immutable attempt. Object operations happen after committing the lease. */
export function exportMaintenance(state: ExportState, runtime: ReturnType<typeof exportRuntime>) {
  async function cleanup(id: string) {
    if (!state.objectStore) return;
    const leaseId = crypto.randomUUID();
    const claim = await state.transaction(async (repo) => {
      const row = await repo.get(id, undefined, true);
      if (!row || active(row) || leased(row)) return;
      const deleting = row.status === "deleting" || (row.expiresAt && row.expiresAt.getTime() <= Date.now());
      if (!deleting && row.cleaned) return;
      if ((deleting || row.status !== "ready") && Object.keys(liveReaders(row.readers)).length) return;
      return repo.update(row, {
        leaseId,
        leaseUntil: new Date(Date.now() + leaseMs),
        ...(deleting && { status: "deleting" as const }),
      });
    });
    if (!claim) return;
    let cleaned = false;
    try {
      const signal = AbortSignal.timeout(leaseMs);
      if (claim.status !== "ready") await state.objectStore.delete(claim.objectKey, signal);
      if (claim.expectedSize && claim.expectedSize > exportLimits.partBytes) {
        // Include a part whose PUT succeeded before its receipt transaction was interrupted.
        for (let i = 1; i <= Math.ceil(claim.expectedSize / exportLimits.partBytes); i++)
          await state.objectStore.delete(partKey(claim, i), signal);
      }
      cleaned = true;
    } catch {
      /* Retry on the next pass, even if only some keys were removed. */
    }
    await state.transaction(async (repo) => {
      const row = await repo.get(id, undefined, true);
      if (row?.leaseId !== leaseId) return;
      if (cleaned && row.status === "deleting") await repo.remove(row);
      else await repo.update(row, { ...release, cleaned: cleaned && row.status === claim.status });
    });
  }

  async function inspect(candidate: ExportRow) {
    if (active(candidate) || candidate.status === "ready") {
      await state.transaction(async (repo) => {
        const row = await repo.get(candidate.id, undefined, true);
        if (!row || row.status !== candidate.status) return;
        if (active(row) && (row.deadline.getTime() <= Date.now() || !(await state.proof(repo, row))))
          await repo.update(row, finish("APP_EXPORT_INTERRUPTED"));
        if (row.status === "ready" && !(await state.verifyWorkspace(row, repo.db)))
          await repo.update(row, { status: "deleting" });
      });
    }
    if (candidate.status === "verifying" && !leased(candidate) && candidate.deadline.getTime() > Date.now()) {
      await runtime
        .complete({ identity: candidate, token: handoff(candidate), requestId: candidate.requestId }, candidate.id)
        .catch(() => {});
    }
    await cleanup(candidate.id);
  }

  async function reconcile() {
    if (!state.objectStore) return;
    let before: string | undefined;
    for (;;) {
      const rows = await state.repo.batch(before);
      if (!rows.length) break;
      for (const row of rows) await inspect(row);
      before = rows.at(-1)!.id;
    }
    // Keys are registered before PUT. A missing exact attempt can only be a late write after cleanup.
    for await (const key of state.objectStore.list("app-exports/")) {
      const match =
        /^app-exports\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/([a-f0-9-]{36})\/(?:application\.tar\.gz|parts\/[1-4])$/.exec(
          key,
        );
      if (!match) continue;
      const row = await state.repo.get(match[1]);
      if (!row || !key.startsWith(objectPrefix(row.id, row.attempt))) await state.objectStore.delete(key);
    }
  }
  return { reconcile, cleanup };
}
