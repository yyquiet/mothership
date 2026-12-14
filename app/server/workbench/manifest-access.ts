import type { DshPreferenceScope } from "@mothership/dsh-integration";
import { credentialInstance, type createSandboxesModule } from "@mothership/sandboxes";
import type { createWorkbenchesModule } from "@mothership/workbenches";

/** Resolve the owner and stable workspace from the same verified binding, never a browser-supplied ID. */
export function manifestAccess(
  secret: string,
  cloud?: Pick<ReturnType<typeof createSandboxesModule>["service"], "runtimeWorkspace"> | null,
  local?: Pick<ReturnType<typeof createWorkbenchesModule>["runtime"], "identity">,
) {
  return async (request: Request): Promise<DshPreferenceScope | null> => {
    const binding = await local?.identity(request);
    if (binding) {
      const { organizationId, memberId, workspaceId } = binding;
      return { organizationId, memberId, workspaceId, workspaceSource: "local" };
    }
    const instance = credentialInstance(secret, request.headers.get("Authorization"));
    const workspace = instance && await cloud?.runtimeWorkspace(instance);
    return workspace ? { ...workspace, workspaceSource: "cloud" } : null;
  };
}
