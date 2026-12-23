import { Elysia } from "elysia";
import { repository } from "./repositories/workbenches";
import { deviceRoutes } from "./routes/device";
import { memberRoutes } from "./routes/member";
import { createBindingService, planLocalStop } from "./services/binding";
import { createCatalog, type WorkbenchesDependencies } from "./services/catalog";
import { createConnections } from "./services/connections";
import { createDeviceAuth } from "./services/device-auth";
import { createOperations } from "./services/operations";

export { planLocalMemberWorkbenches, planLocalStop } from "./services/binding";
export { releaseRoutes } from "./routes/releases";
export type { LocalRuntimeRelease } from "./services/releases";
export { WorkbenchError } from "./services/types";
export type { WorkspaceDeleted } from "./services/binding";
export type { ActiveDevice, LocalBinding } from "./services/types";

/** Assembles local enrollment and device admission around one process-local registry. */
export function createWorkbenchesModule(deps: WorkbenchesDependencies) {
  const connections = createConnections(async (device, at, persist): Promise<boolean> =>
    await catalog.bindingCurrent(device) && (!persist || await repository(deps.db).touch(device, at)));
  const binding = createBindingService(deps.db, deps.identity, connections, deps.onWorkspaceDeleted, !!deps.runtimeRelease && !!deps.updateLocal, deps.launcherRelease);
  const catalog = createCatalog(deps, binding, connections);
  const auth = createDeviceAuth(deps.db, deps.platformOrigin, binding);
  const operations = createOperations(deps.db, binding, connections);
  const plugin = new Elysia({ name: "mothership.local-workbenches" })
    .use(memberRoutes(deps, binding, catalog, operations))
    .use(deviceRoutes(auth));
  return {
    plugin, catalog, connections, runtimeRelease: deps.runtimeRelease, runtime: auth, authorizeControl: auth.authorizeControl,
    acknowledgeRestart: operations.acknowledge,
    async planStop(tx: WorkbenchesDependencies["db"], org: string, member?: string, permanent = false) {
      const affected = await planLocalStop(tx, org, member, permanent, deps.onWorkspaceDeleted);
      return () => { for (const entry of affected) connections.revoke(entry); };
    },
    async sweep() {
      connections.sweep();
      auth.sweep();
      await operations.sweep();
    },
    close() {
      connections.close();
      auth.close();
    },
  };
}

export { workbenchErrorCodes } from "./services/types";
