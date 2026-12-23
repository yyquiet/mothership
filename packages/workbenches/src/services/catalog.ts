import type { Actor, WorkbenchLoginAnchor } from "@mothership/identity";
import type { Workspace } from "@mothership/sandboxes/web";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { CloudWorkbench, WorkbenchItem } from "../../contracts";
import { repository, type Owner } from "../repositories/workbenches";
import type { createBindingService, Identity, MemberSession, WorkspaceDeleted } from "./binding";
import type { createConnections } from "./connections";
import type { LauncherRelease, LocalRuntimeRelease } from "./releases";
import { WorkbenchError, type LocalBinding } from "./types";

/** Application-owned providers keep the package independent of the gateway and Cluster transport. */
export interface WorkbenchesDependencies {
  db: PostgresJsDatabase;
  identity: Identity;
  platformOrigin: string;
  onWorkspaceDeleted?: WorkspaceDeleted;
  cloud?: {
    get(actor: Actor, organizationId: string): Promise<Workspace | null>;
    connect(request: Request, organizationId: string, id: string, returnTo?: string): Promise<Response>;
  };
  launcherRelease?: LauncherRelease;
  runtimeRelease?: LocalRuntimeRelease;
  updateLocal?: (request: Request, target: LocalBinding, anchor: WorkbenchLoginAnchor) => Promise<Response>;
  connectLocal?: (request: Request, target: LocalBinding, returnTo?: string, mode?: "local" | "relay") => Promise<Response>;
  localHandoff?: (target: LocalBinding, login: WorkbenchLoginAnchor, operationId: string, cancel: boolean) => Response;
}

function cloudView(workspace: Workspace): CloudWorkbench {
  const expired = workspace.state === "expired" || (!!workspace.expiresAt && Date.parse(workspace.expiresAt) <= Date.now());
  return { source: "cloud", id: workspace.id, name: "云端工作台", cloud: workspace,
    allowedActions: expired || workspace.operation ? [] : workspace.state === "ready" && !workspace.retained ? ["open"] : ["start"] };
}

/** Aggregates cloud and local workbench views and resolves only active local origin hosts. */
export function createCatalog(deps: WorkbenchesDependencies, binding: ReturnType<typeof createBindingService>, connections: ReturnType<typeof createConnections>) {
  const repo = repository(deps.db);
  async function listOwned(owner: Owner, actor: Actor): Promise<{ items: WorkbenchItem[] }> {
    const [rows, cloud] = await Promise.all([repo.list(owner), deps.cloud?.get(actor, owner.organizationId)]);
    const local = await Promise.all(rows.map(row => binding.view(row)));
    return { items: cloud ? [cloudView(cloud), ...local] : local };
  }
  return {
    listOwned,
    async list(actor: Actor, organizationId: string) { return listOwned(await binding.member(actor, organizationId), actor); },
    async assertLocal(owner: Owner, actor: Actor, id: string) {
      if (await repo.find(id, owner)) return;
      if ((await deps.cloud?.get(actor, owner.organizationId))?.id === id) throw new WorkbenchError(409, "SOURCE_MISMATCH");
    },
    async get(owner: Owner, actor: Actor, id: string) {
      const row = await repo.find(id, owner);
      if (row && !row.revokedAt) return binding.view(row);
      const cloud = await deps.cloud?.get(actor, owner.organizationId);
      if (cloud?.id === id) return cloudView(cloud);
      throw new WorkbenchError(404, "NOT_FOUND");
    },
    async updateLocal(request: Request, session: MemberSession, id: string) {
      const target = await binding.activeBinding(await binding.getOwned(deps.db, session.owner, id));
      if (!target || target.userId !== session.actor.userId) throw new WorkbenchError(404, "NOT_FOUND");
      if (!deps.runtimeRelease || !deps.updateLocal) {
        if (request.method === "GET") return null;
        throw new WorkbenchError(404, "NOT_FOUND", "未配置本地工作台运行包");
      }
      return deps.updateLocal(request, target, session.anchor);
    },
    async resolveLocal(actor: Actor, organizationId: string, id: string) {
      const row = await repo.find(id, await binding.member(actor, organizationId));
      return row ? binding.activeBinding(row) : null;
    },
    async resolveOrigin(originId: string) {
      const origin = await repo.origin(originId);
      if (!origin?.workbenchId) return null;
      const row = await repo.find(origin.workbenchId);
      if (!row || row.bindingGeneration !== origin.bindingGeneration) return null;
      return binding.activeBinding(row);
    },
    bindingCurrent: binding.bindingCurrent,
    /** 仅要求登记仍归当前成员所有，设备离线不改变归属。 */
    async lockWorkspaceOwner(tx: PostgresJsDatabase, scope: Owner & { workspaceId: string }) {
      const row = await repository(tx).find(scope.workspaceId, scope, true);
      return !!row && !row.revokedAt && row.bindingGeneration > 0;
    },
    lockLocalTarget: binding.lockLocalTarget,
    authorizeRuntime: binding.authorizeRuntime,
    async localHandoff(session: MemberSession, id: string, operationId: string, cancel: boolean) {
      const target = await binding.activeBinding(await binding.getOwned(deps.db, session.owner, id));
      if (!target || target.userId !== session.actor.userId || !deps.localHandoff) throw new WorkbenchError(404, "NOT_FOUND");
      return deps.localHandoff(target, session.anchor, operationId, cancel);
    },
    async connect(request: Request, actor: Actor, owner: Owner, id: string, input: {
      expectedOriginId?: string; returnTo?: string; mode?: "local" | "relay"; expectedGeneration?: number;
    }) {
      const row = await repo.find(id, owner);
      if (!row) {
        const cloud = await deps.cloud?.get(actor, owner.organizationId);
        if (cloud?.id !== id || !deps.cloud) throw new WorkbenchError(404, "NOT_FOUND");
        if (input.mode === "local") throw new WorkbenchError(409, "SOURCE_MISMATCH");
        if (input.expectedOriginId) throw new WorkbenchError(409, "GENERATION_CHANGED");
        const response = await deps.cloud.connect(request, owner.organizationId, id, input.returnTo);
        response.headers.set("Cache-Control", "no-store");
        return response;
      }
      if (row.revokedAt) throw new WorkbenchError(404, "NOT_FOUND");
      const target = await binding.activeBinding(row);
      if (!target && !row.bindingGeneration) throw new WorkbenchError(409, "PAIRING_REQUIRED", "请先配对设备");
      if (!target || (input.expectedOriginId && target.originId !== input.expectedOriginId)) throw new WorkbenchError(409, "GENERATION_CHANGED");
      if (input.mode === "local" && input.expectedGeneration !== target.bindingGeneration)
        throw new WorkbenchError(409, "GENERATION_CHANGED", "工作台已换绑，请重新确认设备");
      const device = connections.current(id);
      if (!device || device.credentialEpoch !== target.credentialEpoch || !deps.connectLocal) throw new WorkbenchError(503, "DEVICE_OFFLINE", "设备未连接");
      if (device.dshState === "failed") throw new WorkbenchError(503, "DSH_FAILED", "设备上的 DSH 启动失败");
      if (device.dshState !== "ready") throw new WorkbenchError(425, "DSH_STARTING", "设备正在准备 DSH");
      if (input.mode === "local" && !device.direct?.port)
        throw new WorkbenchError(409, "LOCAL_OPEN_UNAVAILABLE", "当前版本无法在本机打开，请更新启动器和运行包");
      return deps.connectLocal(request, target, input.returnTo, input.mode);
    },
  };
}
