import { expect, test } from "bun:test";
import { createS3ObjectStore } from "@mothership/oss";
import { withRustfs } from "./rustfs-fixture";
import { catalogFixture, testUrl } from "./plugin-catalog-fixture";

test.skipIf(!testUrl)(
  "admin route requires platform admin and only exposes approved management operations",
  async () => {
    await using f = await catalogFixture();
    const route = "/api/plugins/" + f.entry.id;
    const call = (suffix: string, method = "GET", body?: unknown, cookie = f.cookie) =>
      f.request(f.app, route + suffix, { method, body, cookie });
    expect((await f.request(f.app, route)).status).toBe(401);
    expect((await call("", "GET", undefined, await f.signInMember())).status).toBe(403);
    expect((await call("")).status).toBe(200);
    expect((await call("/history")).status).toBe(200);
    expect(
      (await call("/organizations", "PATCH", { organizationIds: [f.scope.organizationId], revision: 1 })).status,
    ).toBe(409);
    expect(
      (
        await call("/organizations", "PATCH", {
          organizationIds: [f.scope.organizationId],
          revision: await f.revision(),
        })
      ).status,
    ).toBe(200);
    expect((await call("/enabled", "PATCH", { enabled: false, revision: await f.revision() })).status).toBe(200);
    for (const [method, suffix] of [
      ["DELETE", ""],
      ["PUT", "/draft"],
      ["POST", "/publish"],
      ["DELETE", "/draft"],
      ["POST", "/versions/" + f.v1.id + "/copy-draft"],
    ]) {
      expect((await call(suffix!, method, { revision: await f.revision() })).status).toBe(404);
    }
  },
  30000,
);

test.skipIf(!testUrl || !process.env.MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP)(
  "only a granted published version streams private immutable bytes",
  async () => {
    await withRustfs(async (rustfs) => {
      expect((await rustfs.runInit()).code).toBe(0);
      const s3 = createS3ObjectStore(await rustfs.appConfig());
      try {
        await using f = await catalogFixture(s3);
        const file = (id: string) => f.runtimeRequest("/catalog/" + f.entry.id + "/versions/" + id + "/download");
        expect((await file(f.v1.id)).status).toBe(404);
        await f.setGrants(null);
        const response = await file(f.v1.id);
        expect(response.status).toBe(200);
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("x-content-sha256")).toBe(f.definition.sha256);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(f.bytes);
        const preview = await f.request(
          f.app,
          "/api/plugins/" + f.entry.id + "/versions/" + f.v1.id + "/file?path=untrusted.html",
          { cookie: f.cookie },
        );
        expect(preview.headers.get("content-type")).toContain("application/json");
        expect(await preview.json()).toMatchObject({ path: "untrusted.html", text: f.content });
        const raw = await f.request(
          f.app,
          "/api/plugins/" + f.entry.id + "/versions/" + f.v1.id + "/file?path=untrusted.html&download=1",
          { cookie: f.cookie },
        );
        expect(raw.headers.get("content-disposition")).toContain("attachment;");
        expect(raw.headers.get("content-type")).toBe("application/octet-stream");
        expect(await raw.text()).toBe(f.content);
        expect((await file(f.artifactId)).status).toBe(404);
        expect((await file((await f.pending()).submissionId)).status).toBe(404);
        const other = await f.request(f.identity.plugin, "/api/organizations", {
          cookie: f.cookie,
          body: { name: "Other organization" },
        });
        const otherId = (await other.json()).id;
        await f.setGrants([otherId]);
        expect((await file(f.v1.id)).status).toBe(404);
        await f.setGrants(null);
        const originalRead = s3.read.bind(s3);
        s3.read = async (...args) => {
          const result = await originalRead(...args);
          await f.setGrants([]);
          return result;
        };
        expect((await file(f.v1.id)).status).toBe(404);
      } finally {
        s3.close();
      }
    });
  },
  180000,
);

test.skipIf(!testUrl)(
  "a missing or misbound enterprise pin prevents first approval in the publication transaction",
  async () => {
    await using f = await catalogFixture();
    const s = f.domains.skill;
    const entry = await s.create(f.actor, { key: "test", name: "Skill", definition: { fixture: true } });
    const pin = await s.publishDraft(f.actor, entry.id, entry.revision);
    for (const [resourceId, versionId, status] of [
      [entry.id, crypto.randomUUID(), 422],
      [crypto.randomUUID(), pin.id, 422],
      [entry.id, pin.id, 200],
    ] as const) {
      const body = await f.pending([{ kind: "skill", resourceId, versionId }]);
      const path = "/api/plugins/submissions/" + body.submissionId;
      const response = await f.request(f.app, path + "/approve", { body, cookie: f.cookie });
      expect(response.status).toBe(status);
      expect(await (await f.request(f.app, path, { cookie: f.cookie })).json()).toMatchObject({
        status: status === 422 ? "pending" : "published",
      });
    }
  },
  30000,
);
