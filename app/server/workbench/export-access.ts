import { requestIdFor } from "@mothership/api/server";
import { can } from "@mothership/authorization";
import { IdentityError, type createIdentityModule } from "@mothership/identity";
import type { AppExportScope, AppExportContext } from "@mothership/plugins";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import type { createSandboxesModule } from "@mothership/sandboxes";
import type { createWorkbenchesModule } from "@mothership/workbenches";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

/** 生成还要求活跃实例及原登录证明。控制台下载只依赖当前登录、原成员代次和稳定工作台。 */
export function exportAccess(
  identity: ReturnType<typeof createIdentityModule>,
  cloud?: ReturnType<typeof createSandboxesModule>["service"],
  local?: ReturnType<typeof createWorkbenchesModule>["catalog"],
) {
  async function verifyWorkspace(scope: AppExportScope, tx: PostgresJsDatabase) {
    const binding = { ...scope, membershipGeneration: scope.generation };
    const device = scope.workspaceKind === "local";
    if (!(await identity.lockActiveWorkbenchMember(tx, binding, device ? "workbench.manage" : "workspace.open")))
      return false;
    return (await (device ? local : cloud)?.lockWorkspaceOwner(tx, binding)) ?? false;
  }
  async function authorized(scope: PluginWorkspaceIdentity) {
    const member = await identity.activeMember(scope.organizationId, scope.memberId);
    return member?.userId === scope.userId && can(member, "plugin.export") ? member : null;
  }
  async function browserScope(binding: PluginWorkspaceIdentity, workspaceKind: AppExportScope["workspaceKind"]) {
    const member = await authorized(binding);
    return member && { ...binding, generation: member.generation, workspaceKind };
  }
  async function consoleContext(
    request: Request,
    target: {
      organizationId: string;
      workspaceId: string;
      source: AppExportScope["workspaceKind"];
    },
  ): Promise<AppExportContext | null> {
    const login = await identity.actorSession(request.headers);
    if (!login) return null;
    const { actor, anchor } = login;
    const { organizationId, workspaceId, source: workspaceKind } = target;
    await identity.requireOrg(actor, organizationId, "plugin.export");
    const member = await identity.membership(organizationId, actor.userId);
    if (!member) throw new IdentityError(404, "Workspace unavailable");
    const scope = {
      userId: actor.userId,
      organizationId,
      workspaceId,
      workspaceKind,
      memberId: member.id,
      generation: member.generation,
    };
    return {
      identity: scope,
      requestId: requestIdFor(request),
      async verify(tx) {
        if (!tx) return (await identity.actorSession(request.headers))?.anchor.id === anchor.id;
        const expiry = await identity.lockWorkbenchMemberSession(
          tx,
          anchor,
          {
            ...scope,
            membershipGeneration: scope.generation,
          },
          "plugin.export",
        );
        return !!expiry && expiry > new Date();
      },
    };
  }
  return {
    verifyWorkspace,
    browserScope,
    consoleContext,
    canExport: async (binding: PluginWorkspaceIdentity) => !!(await authorized(binding)),
  };
}
