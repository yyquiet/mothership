import type { DshPreferenceScope } from "../repositories/resource-preferences";
import { Elysia } from "elysia";
import type { createManifestService } from "../services/manifest";

/** Resolves an authenticated instance or device to its stable workspace. */
export type ManifestAccess = (request: Request) => Promise<DshPreferenceScope | null>;

/** Serves the manifest to the currently authenticated workspace instance. */
export function createManifestRoutes(access: ManifestAccess, manifest: ReturnType<typeof createManifestService>) {
  return new Elysia({ name: "mothership.dsh-integration" })
    .get("/api/v1/runtime/manifest", async ({ request, set, status }) => {
      set.headers["Cache-Control"] = "no-store";
      const scope = await access(request);
      if (!scope?.workspaceId || !scope.workspaceSource) return status(403, { error: "Workspace not authorized" });
      return manifest(scope, request);
    });
}
