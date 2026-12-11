import { Elysia, t } from "elysia";
import type { readCloudDshRelease } from "../services/cloud-release";

/** Only the exact digest of this deployment can resolve to an artifact. */
export function createCloudDshReleaseRoutes(release: Awaited<ReturnType<typeof readCloudDshRelease>>) {
  return new Elysia({ name: "mothership.cloud-dsh-release" })
    .get("/downloads/cloud-dsh/v1/bundles/:sha256", ({ params, status }) => {
      if (!/^[a-f0-9]{64}$/.test(params.sha256)) return status(400, { error: "Invalid release digest" });
      if (params.sha256 !== release.descriptor.sha256) return status(404, { error: "Cloud DSH release is no longer current" });
      return new Response(release.bytes, { headers: {
        "Content-Type": "application/gzip",
        "Content-Length": String(release.descriptor.bytes),
        "Cache-Control": "no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
        ETag: JSON.stringify(release.descriptor.sha256),
      } });
    }, { params: t.Object({ sha256: t.String() }), detail: { summary: "Download the current cloud DSH extensions" } });
}
