import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import type { ResourceScope } from "@mothership/publications";
import { credentialInstance } from "@mothership/sandboxes";

type WorkspaceRuntime = {
  runtimeIdentity(id: string): Promise<PluginWorkspaceIdentity | null>;
  runtimeBinding(id: string): Promise<Pick<PluginWorkspaceIdentity, "instanceId" | "workspaceId"> | null>;
  runtimeScope(id: string): Promise<ResourceScope | null>;
};

/** Resolves Host credentials and distinguishes unverified callers from known instances that lost access. */
export function pluginRuntimeIdentity(secret: string, runtime: WorkspaceRuntime | null) {
  return async (request: Request) => {
    const instanceId = credentialInstance(secret, request.headers.get("Authorization"));
    if (!instanceId) return null;
    if (!runtime) throw new Error("Runtime unavailable");
    const identity = await runtime.runtimeIdentity(instanceId);
    if (identity) return identity;
    // The scope used by manifest bootstrap can be live before the running Host binding is ready.
    if (await runtime.runtimeScope(instanceId)) throw new Error("Runtime identity not ready");
    const binding = await runtime.runtimeBinding(instanceId);
    return binding ? { denied: binding } : ("denied" as const);
  };
}
