import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { WorkbenchOperation } from "../../contracts";
import { operationRepository } from "../repositories/operations";
import type { OperationRow } from "../repositories/workbenches";
import type { createBindingService, MemberSession } from "./binding";
import type { createConnections } from "./connections";
import { WorkbenchError, type ActiveDevice } from "./types";

type Report = { operationId: string; result: "accepted" | "ready" | "failed"; diagnosticCode?: string };
const pending = (row: OperationRow) => row.status === "queued" || row.status === "dispatched";

function view(row: OperationRow): WorkbenchOperation {
  return { id: row.id, workbenchId: row.workbenchId, kind: row.kind, bindingGeneration: row.bindingGeneration, status: row.status,
    createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(), dispatchedAt: row.dispatchedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null, errorCode: row.errorCode };
}

/** Queues one restart for a live failed instance and fences acknowledgements by device socket. */
export function createOperations(db: PostgresJsDatabase, binding: ReturnType<typeof createBindingService>, connections: ReturnType<typeof createConnections>) {
  const repo = operationRepository(db);
  return {
    async restart(session: MemberSession, id: string, key: string, expectedGeneration: number) {
      await repo.expire(new Date());
      const { row, device } = await db.transaction(async tx => {
        await binding.lockMember(tx, session);
        const enrollment = await binding.getOwned(tx, session.owner, id, true);
        const locked = operationRepository(tx);
        const original = await locked.byKey(id, key);
        if (original) {
          if (original.bindingGeneration !== expectedGeneration) throw new WorkbenchError(409, "IDEMPOTENCY_CONFLICT");
          return { row: original };
        }
        if (enrollment.bindingGeneration !== expectedGeneration) throw new WorkbenchError(409, "GENERATION_CHANGED");
        const device = connections.current(id);
        if (!device || device.credentialEpoch !== enrollment.credentialEpoch) throw new WorkbenchError(503, "DEVICE_OFFLINE");
        if (device.dshState !== "failed") throw new WorkbenchError(409, "DSH_STATE");
        const createdAt = new Date();
        const row = await locked.enqueue({ workbenchId: id, requestKey: key, bindingGeneration: expectedGeneration, connectionId: device.connectionId,
          // The launcher allows 150s for two native attempts. Leave room for dispatch and teardown.
          createdAt, expiresAt: new Date(createdAt.getTime() + 180_000) });
        if (!row) throw new WorkbenchError(409, "OPERATION_BUSY");
        return { row, device };
      });
      if (!device) return { operation: view(row), status: pending(row) ? 202 : 200 };
      // A committed dispatch fences the send and its acknowledgements. Never send twice after uncertain delivery.
      const dispatched = await db.transaction(async tx => {
        if (connections.current(id) !== device || !await binding.lockLocalTarget(tx, device)) return undefined;
        if (connections.current(id) !== device) return undefined;
        return operationRepository(tx).dispatch(row, new Date());
      });
      let visible = dispatched ?? row;
      if (dispatched && connections.current(id) === device && !device.signal.aborted) {
        try {
          device.send(JSON.stringify({ v: 1, type: "restart", operationId: row.id,
            bindingGeneration: row.bindingGeneration, connectionId: device.connectionId }));
          return { operation: view(visible), status: 202 };
        } catch {
          visible = await repo.failDispatch(row.id, new Date(), "RESULT_UNKNOWN") ?? await repo.byId(id, row.id) ?? visible;
        }
      } else {
        visible = await repo.failDispatch(row.id, new Date(), "DEVICE_OFFLINE") ?? await repo.byId(id, row.id) ?? visible;
      }
      return { operation: view(visible), status: 202 };
    },
    async get(session: MemberSession, id: string, operationId: string) {
      await binding.getOwned(db, session.owner, id);
      await repo.expire(new Date());
      const row = await repo.byId(id, operationId);
      if (!row) throw new WorkbenchError(404, "NOT_FOUND");
      return view(row);
    },
    async acknowledge(device: ActiveDevice, report: Report) {
      const { result } = report;
      if (result === "accepted" || connections.current(device.workspaceId) !== device) return;
      await db.transaction(async tx => {
        if (!await binding.lockLocalTarget(tx, device) || connections.current(device.workspaceId) !== device) return;
        await operationRepository(tx).report(report.operationId, device.workspaceId, device.bindingGeneration, device.connectionId,
          new Date(), result, report.diagnosticCode);
      });
    },
    sweep: () => repo.expire(new Date()),
  };
}
