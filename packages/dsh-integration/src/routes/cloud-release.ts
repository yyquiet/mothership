import { createHmac, timingSafeEqual } from "node:crypto";
import { Elysia, t } from "elysia";
import type { readCloudDshRelease } from "../services/cloud-release";

/** Instance proof is verified before looking up the member and current workspace binding. */
export interface CloudReleaseAccess {
  key(instanceId: string): string;
  active(instanceId: string): Promise<boolean>;
}

async function authorized(request: Request, digest: string, access: CloudReleaseAccess) {
  const proof = /^Mothership ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(\d{13})\.([a-zA-Z0-9_-]{43})$/.exec(
    request.headers.get("authorization") ?? "",
  );
  if (!proof) return false;
  const [, id, time, signature] = proof;
  if (Math.abs(Date.now() - Number(time)) > 60_000) return false;
  const expected = createHmac("sha256", access.key(id)).update(["cloud-dsh", id, digest, time].join(":")).digest("base64url");
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature)) && await access.active(id);
}

/** Only the exact digest of this deployment can resolve to an artifact. */
export function createCloudDshReleaseRoutes(release: Awaited<ReturnType<typeof readCloudDshRelease>>, access: CloudReleaseAccess) {
  return new Elysia({ name: "mothership.cloud-dsh-release" })
    .get("/downloads/cloud-dsh/v1/bundles/:sha256", async ({ params, status, request }) => {
      if (!/^[a-f0-9]{64}$/.test(params.sha256)) return status(400, { error: "Invalid release digest" });
      if (!await authorized(request, params.sha256, access)) return status(403, { error: "Invalid workspace proof" });
      if (params.sha256 !== release.descriptor.sha256) return status(404, { error: "Cloud DSH release is no longer current" });
      return new Response(release.bytes, { headers: {
        "Content-Type": "application/gzip",
        "Content-Length": String(release.descriptor.bytes),
        "Cache-Control": "no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
        ETag: JSON.stringify(release.descriptor.sha256),
      } });
    }, { params: t.Object({ sha256: t.String() }), detail: { summary: "Download the current cloud DSH runtime" } });
}
