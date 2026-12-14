import { expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloudDshRelease } from "../src";

test("startup checks the embedded descriptor and serves only the current compressed bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mothership-cloud-release-"));
  try {
    const instanceId = crypto.randomUUID(), key = "fixture";
    const access = { key: () => key, active: async (id: string) => id === instanceId };
    const managed = { format: 1, bootstrapApi: 1, dshVersion: "0.2.2-rc.5", entries: [], disabledNativeIds: [] };
    const archive = await new Bun.Archive({ "managed.json": JSON.stringify(managed), "relay.mjs": "export {}" }, { compress: "gzip" }).bytes();
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const release = { format: 1, bootstrapApi: 1, dshVersion: managed.dshVersion, bytes: archive.byteLength, sha256 };
    await Bun.write(join(dir, "managed.tar.gz"), archive);
    await Bun.write(join(dir, "release.json"), JSON.stringify(release));
    const { descriptor, routes } = await createCloudDshRelease(dir, access);
    expect(descriptor).toEqual(release);
    const download = (digest: string, id = instanceId, time = Date.now(), signed = digest) => {
      const proof = createHmac("sha256", key).update(["cloud-dsh", id, signed, time].join(":")).digest("base64url");
      return routes.handle(new Request("http://localhost/downloads/cloud-dsh/v1/bundles/" + digest,
        { headers: { Authorization: "Mothership " + [id, time, proof].join(".") } }));
    };
    expect((await routes.handle(new Request("http://localhost/downloads/cloud-dsh/v1/bundles/" + sha256))).status).toBe(403);
    expect((await download(sha256, crypto.randomUUID())).status).toBe(403);
    expect((await download(sha256, instanceId, Date.now() - 120_000)).status).toBe(403);
    expect((await download(sha256, instanceId, Date.now(), "0".repeat(64))).status).toBe(403);
    const response = await download(sha256);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/gzip");
    expect(response.headers.get("etag")).toBe(JSON.stringify(sha256));
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(archive);
    expect((await download("f".repeat(64))).status).toBe(404);
    expect((await download("f123f1")).status).toBe(400);

    await Bun.write(join(dir, "release.json"), JSON.stringify({ ...release, dshVersion: "0.0.1" }));
    await expect(createCloudDshRelease(dir, access)).rejects.toThrow();
    await Bun.write(join(dir, "release.json"), JSON.stringify({ ...release, sha256: "a".repeat(64) }));
    await expect(createCloudDshRelease(dir, access)).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
