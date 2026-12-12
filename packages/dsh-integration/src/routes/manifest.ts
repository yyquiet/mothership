import type { ResourceAccess } from "@mothership/publications";
import { Elysia } from "elysia";
import type { createManifestService } from "../services/manifest";

/** Serves the manifest to the currently authenticated workspace instance. */
export function createManifestRoutes(access: ResourceAccess, manifest: ReturnType<typeof createManifestService>) {
  return new Elysia({ name: "mothership.dsh-integration" })
    .get("/api/v1/runtime/manifest", async ({ request, set, status }) => {
      set.headers["Cache-Control"] = "no-store";
      const scope = await access(request);
      if (!scope) return status(403, { error: "Workspace not authorized" });
      return manifest(scope, request);
    });
}
