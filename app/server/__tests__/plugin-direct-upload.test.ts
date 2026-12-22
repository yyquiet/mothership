import { afterAll, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { createPluginsModule, defaultArchiveLimits } from "@mothership/plugins";
import type { PluginApprovalReply, PluginDirectPublishInput, PluginUploadPreview } from "@mothership/plugins/contracts";
import { pluginTestState, seedReviewCandidate } from "@mothership/plugins/testing";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { catalogFixture } from "./plugin-catalog-fixture";
import { fixtureBundle } from "./plugin-upload-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const admin = url ? openDatabase(url).client : null;
const dbTest = test.skipIf(!admin);
afterAll(async () => { await admin?.end(); });

function memoryStore(): ObjectStore {
  const objects = new Map<string, { bytes: Uint8Array; metadata: { size: number; contentType: string } }>();
  return {
    async put(key, body, { contentType }) {
      const bytes = body instanceof Uint8Array ? body.slice() : new Uint8Array(await new Response(body).arrayBuffer());
      const metadata = { size: bytes.length, contentType };
      objects.set(key, { bytes, metadata });
      return metadata;
    },
    async read(key) {
      const object = objects.get(key);
      if (!object) throw new ObjectStoreError("missing", "missing");
      return { body: new Response(Buffer.from(object.bytes)).body!, metadata: object.metadata };
    },
    async head(key) { return objects.get(key)?.metadata ?? null; },
    async *list(prefix) { for (const key of objects.keys()) if (key.startsWith(prefix)) yield key; },
    async delete(key) { objects.delete(key); },
    close() {},
  };
}

async function reply(response: Response, status = 200) {
  const body = await response.json();
  expect(response.status).toBe(status);
  expect(body.requestId).toBeString();
  expect(body.requestId).toBe(response.headers.get("X-Request-Id"));
  if (status >= 400) {
    expect(body.error.code).toMatch(/^[A-Z][A-Z0-9_]*$/);
    expect(body).not.toHaveProperty("data");
    return body.error;
  }
  expect(body).not.toHaveProperty("error");
  return body.data;
}

function uploadRequest(bytes: Uint8Array, cookie: string, extra?: (body: FormData) => void) {
  const body = new FormData();
  body.append("file", new Blob([Buffer.from(bytes)], { type: "application/gzip" }), "plugin.tgz");
  extra?.(body);
  return new Request("http://localhost/api/plugins/uploads", {
    method: "POST", headers: { cookie, origin: "http://localhost" }, body,
  });
}

async function fixture(db: Awaited<ReturnType<typeof temporaryDatabase>>["db"]) {
  const accounts = await enterpriseFixture(db);
  const member = {
    ...accounts.scope,
    userId: (await accounts.identity.directory.member(accounts.scope))!.userId,
    workspaceId: crypto.randomUUID(),
    instanceId: crypto.randomUUID(),
  };
  // Only the subscriber can resolve a runtime. The administrator has just a console session.
  const token = crypto.randomUUID();
  let uploadAllowed = true;
  const mod = createPluginsModule({
    db, compatibility: pluginCompatibility, objectStore: memoryStore(),
    limits: { ...defaultArchiveLimits, compressedBytes: 8192 },
    identity: {
      ...accounts.identity,
      async activePlatformPermission(tx, userId, action) {
        if (action === "plugin.upload" && !uploadAllowed) return false;
        return accounts.identity.activePlatformPermission(tx, userId, action);
      },
    },
    verifyUploadProof: async () => false,
    resolveRuntime: async request => request.headers.get("authorization") === "Bearer " + token ? member : null,
  });
  const app = createApp(accounts.identity.plugin, mod.plugin);
  const upload = (bytes: Uint8Array, cookie = accounts.cookie, extra?: (body: FormData) => void) =>
    app.handle(uploadRequest(bytes, cookie, extra));
  const publish = (id: string, body: unknown, cookie = accounts.cookie) =>
    accounts.request(app, "/api/plugins/uploads/" + id + "/publish", { body, cookie });
  const preview = async (version = "1.0.0") => {
    const { bytes, input } = await fixtureBundle("Test upload", version);
    const data: PluginUploadPreview = await reply(await upload(bytes));
    expect(data.definition).toMatchObject({
      packageName: input.packageName, packageVersion: version, size: bytes.length, sha256: input.sha256,
    });
    const body: PluginDirectPublishInput = {
      operationId: crypto.randomUUID(), artifactSha256: input.sha256, resourceRevision: data.current?.revision ?? null,
      name: "Console release", notes: "Release " + version,
    };
    return { data, body, send: () => publish(data.id, body) };
  };
  const consoleRequest = (path: string, body?: unknown, method = body ? "PATCH" : "GET") => accounts.request(app, "/api/plugins" + path, {
    cookie: accounts.cookie, method, body,
  });
  const download = ({ resourceId, id }: PluginApprovalReply) => accounts.request(app,
    "/api/v1/runtime/plugins/catalog/" + resourceId + "/versions/" + id + "/download", { bearer: token });
  return {
    accounts, member, upload, preview, publish, consoleRequest, download, reconcile: mod.reconcile,
    revokeUpload() { uploadAllowed = false; },
  };
}

dbTest("direct upload and confirmation require an administrator and reject untrusted metadata", async () => {
  await using isolated = await temporaryDatabase(url!, admin!);
  const { accounts, upload, preview, publish, consoleRequest, revokeUpload } = await fixture(isolated.db);
  const cookie = await accounts.signInMember();
  const { bytes } = await fixtureBundle();
  await reply(await upload(bytes, ""), 401);
  await reply(await upload(bytes, cookie), 403);
  await reply(await upload(Buffer.from("invalid archive")), 422);
  expect((await reply(await upload(Buffer.alloc(8193)), 422)).code).toBe("ARCHIVE_LIMIT");
  expect((await reply(await upload(Buffer.alloc(80 * 1024)), 413)).code).toBe("ARCHIVE_LIMIT");
  await reply(await consoleRequest("/uploads", { file: "plugin.tgz" }, "POST"), 415);
  await reply(await upload(bytes, accounts.cookie, form => form.append("organizationIds", "null")), 422);
  await reply(await upload(bytes, accounts.cookie, form => form.append("file", form.get("file")!)), 422);

  const { data, body } = await preview();
  await reply(await publish(data.id, body, ""), 401);
  await reply(await publish(data.id, body, cookie), 403);
  const other = await enterpriseFixture(isolated.db);
  expect((await reply(await publish(data.id, body, other.cookie), 404)).code).toBe("UPLOAD_NOT_FOUND");
  for (const change of [
    { definition: {} }, { organizationIds: null }, { userIds: [] }, { enabled: true }, { resourceRevision: "1" },
    { name: " " }, { notes: "x".repeat(2001) }, { operationId: "invalid" },
  ]) await reply(await publish(data.id, { ...body, ...change }), 422);
  const mismatch = await publish(data.id, { ...body, artifactSha256: "0".repeat(64) });
  expect((await reply(mismatch, 409)).code).toBe("ARTIFACT_CHANGED");
  // The preview account still has read/write/publish, but loses upload at commit time.
  revokeUpload();
  expect((await reply(await publish(data.id, body), 403)).code).toBe("ADMIN_REQUIRED");
  expect(await reply(await consoleRequest(""))).toEqual([]);
  expect(await reply(await consoleRequest("/submissions"))).toEqual([]);
});

dbTest("console publication is immutable, idempotent and disabled with no grants or workbench submission", async () => {
  await using isolated = await temporaryDatabase(url!, admin!);
  const { preview, publish, consoleRequest, download, accounts } = await fixture(isolated.db);
  const { data, body, send } = await preview();
  expect(data.current).toBeNull();
  expect(data.dependencyWarnings).toEqual([]);
  expect(data.definition.files).toContainEqual(expect.objectContaining({ path: "host.mjs" }));
  expect(await pluginTestState(isolated.db).artifacts(data.definition.artifactId)).toMatchObject([{
    sourceKind: "console", uploaderId: accounts.actor.userId, workspaceId: null, organizationId: null, tokenDigest: null,
  }]);
  expect(await reply(await consoleRequest(""))).toEqual([]);
  const results = await Promise.all([send(), send()]);
  const first: PluginApprovalReply = await reply(results[0]);
  expect(await reply(results[1])).toEqual(first);
  expect(first).toMatchObject({
    number: 1, name: body.name, notes: body.notes, definition: { ...data.definition, adminUpload: true },
  });
  const changed = await publish(data.id, { ...body, notes: "changed" });
  expect((await reply(changed, 409)).code).toBe("OPERATION_CONFLICT");
  await reply(await publish(data.id, { ...body, operationId: crypto.randomUUID() }), 409);
  const entry = "/" + first.resourceId;
  expect(await reply(await consoleRequest(entry))).toMatchObject({
    currentVersionId: first.id, enabled: false, organizationIds: [], userIds: [], draft: null, versions: [first],
  });
  expect(await reply(await consoleRequest("/submissions"))).toEqual([]);
  expect((await download(first)).status).toBe(404);
  const file = await consoleRequest(entry + "/versions/" + first.id + "/file?path=host.mjs&download=1");
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("export function apply() {}");
});

dbTest("direct updates recheck the observed revision and preserve independent grants and activation", async () => {
  await using isolated = await temporaryDatabase(url!, admin!);
  const { preview, upload, consoleRequest, download, member } = await fixture(isolated.db);
  const initial = await preview();
  const first: PluginApprovalReply = await reply(await initial.send());
  const entry = "/" + first.resourceId;
  const before = await reply(await consoleRequest(entry));
  const stale = await preview("1.1.0");
  const grants = { organizationIds: [member.organizationId], userIds: [member.userId] };
  const granted = await reply(await consoleRequest(entry + "/organizations", { revision: before.revision, ...grants }));
  expect((await reply(await stale.send(), 409)).code).toBe("RESOURCE_REVISION_CHANGED");
  const active = await reply(await consoleRequest(entry + "/enabled", { revision: granted.revision, enabled: true }));
  const next = await preview("2.0.0");
  expect(next.data.current).toMatchObject({
    id: first.resourceId, packageVersion: "1.0.0", revision: active.revision, enabled: true, ...grants,
  });
  const second: PluginApprovalReply = await reply(await next.send());
  expect(second).toMatchObject({ resourceId: first.resourceId, number: 2, definition: { adminUpload: true } });
  expect(await reply(await initial.send())).toEqual(first);
  const nonNew = await upload((await fixtureBundle("Changed bytes", "2.0.0+other")).bytes);
  expect((await reply(nonNew, 409)).code).toBe("VERSION_NOT_NEW");
  expect(await reply(await consoleRequest(entry))).toMatchObject({
    currentVersionId: second.id, enabled: true, ...grants, versions: [second, first],
  });
  for (const version of [first, second]) {
    const response = await download(version);
    expect(response.status).toBe(200);
    expect(Bun.CryptoHasher.hash("sha256", await response.arrayBuffer(), "hex")).toBe(version.definition.sha256);
  }
  const latest = await reply(await consoleRequest(entry));
  await reply(await consoleRequest(entry + "/versions/" + second.id, { revision: latest.revision }, "DELETE"));
  const replacement = await preview("2.1.0");
  expect(replacement.data.current).toMatchObject({ enabled: true, withdrawnAt: expect.any(String), ...grants });
  await reply(await replacement.send(), 200);
  expect((await download(second)).status).toBe(404);
});

dbTest("a pending workbench submission blocks a direct release even when submitted after preview", async () => {
  await using isolated = await temporaryDatabase(url!, admin!);
  const { member, preview, upload, consoleRequest } = await fixture(isolated.db);
  const candidate = await preview("2.0.0");
  const packageName = candidate.data.definition.packageName;
  const pending = await seedReviewCandidate(isolated.db, member, { packageName });
  expect((await reply(await candidate.send(), 409)).code).toBe("SUBMISSION_CONFLICT");
  await reply(await upload((await fixtureBundle("Later", "3.0.0")).bytes), 409);
  const state = pluginTestState(isolated.db);
  expect(await state.ownersByName(packageName)).toEqual([]);
  expect(await state.submissions()).toMatchObject([{ id: pending.id, status: "pending" }]);

  const approval = await consoleRequest("/submissions/" + pending.id + "/approve", pending.input, "POST");
  const first: PluginApprovalReply = await reply(approval);
  expect((await reply(await candidate.send(), 409)).code).toBe("RESOURCE_REVISION_CHANGED");
  const update = await preview("2.0.0");
  expect(await reply(await update.send())).toMatchObject({ resourceId: first.resourceId, number: 2 });
  expect(await state.ownersByName(packageName)).toMatchObject([{ resourceId: first.resourceId, userId: member.userId }]);
});

async function prepareMemberUpload(
  db: Parameters<typeof fixture>[0],
  { accounts, member }: Awaited<ReturnType<typeof fixture>>,
  candidate: Awaited<ReturnType<typeof fixtureBundle>>,
  resourceId: string,
) {
  const proof = crypto.randomUUID();
  const options = {
    identity: accounts.identity, compatibility: pluginCompatibility, objectStore: memoryStore(),
    verifyUploadProof: async (binding: { proofId: string }) => binding.proofId === proof,
    resolveRuntime: async () => null,
  };
  const mod = createPluginsModule({ ...options, db });
  const app = createApp(mod.plugin);
  const context = { identity: member, verify: async () => true, issueProof: () => proof };
  const intent = await mod.browser(new Request("http://localhost/api/v1/workbench/plugins/upload-intents", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...candidate.input, resourceId }),
  }), context);
  expect(intent.status).toBe(201);
  const { id, token } = await intent.json();
  const send = () => app.handle(new Request("http://localhost/api/v1/runtime/plugins/uploads/" + id, {
    method: "PUT", headers: { authorization: "PluginUpload " + token }, body: Buffer.from(candidate.bytes),
  }));
  return { id, send, options };
}

dbTest("workbench freeze rejects updates without a publication snapshot", async () => {
  await using isolated = await temporaryDatabase(url!, admin!);
  const { db } = isolated;
  const f = await fixture(db);
  const candidate = await fixtureBundle();
  const resourceId = crypto.randomUUID();
  await pluginTestState(db).claimName(resourceId, candidate.input.packageName, f.member.userId);
  const { id, send } = await prepareMemberUpload(db, f, candidate, resourceId);
  expect((await reply(await send(), 409)).code).toBe("RESOURCE_UNAVAILABLE");
  expect(await pluginTestState(db).forArtifact(id)).toHaveLength(0);
});

dbTest("workbench freeze keeps a withdrawn release as the minimum version to exceed", async () => {
  await using isolated = await temporaryDatabase(url!, admin!);
  const { db } = isolated;
  const f = await fixture(db);
  const candidate = await fixtureBundle();
  const first = await seedReviewCandidate(db, f.member, { packageName: candidate.input.packageName });
  const { id, resourceId } = await reply(await f.consoleRequest("/submissions/" + first.id + "/approve", first.input, "POST"));
  const { revision } = await reply(await f.consoleRequest("/" + resourceId));
  await reply(await f.consoleRequest("/" + resourceId + "/versions/" + id, { revision }, "DELETE"));
  const attempt = await prepareMemberUpload(db, f, candidate, resourceId);
  expect((await reply(await attempt.send(), 409)).code).toBe("VERSION_NOT_NEW");
  expect(await pluginTestState(db).forArtifact(attempt.id)).toHaveLength(0);
});

for (const release of ["direct publication", "approval"]) {
  dbTest(`workbench freeze rechecks the version after a concurrent ${release} commits`, async () => {
    await using isolated = await temporaryDatabase(url!, admin!);
    const { db } = isolated;
    const f = await fixture(db);
    const { accounts, member, consoleRequest, preview } = f;
    const candidate = await fixtureBundle("Member update", release === "approval" ? "1.9.0" : "2.0.0+other");
    const { packageName } = candidate.input;
    const first = await seedReviewCandidate(db, member, { packageName });
    const { resourceId } = await reply(await consoleRequest("/submissions/" + first.id + "/approve", first.input, "POST"));
    const { id, send, options } = await prepareMemberUpload(db, f, candidate, resourceId);
    const { upload } = await db.transaction(async tx => {
      // Hold the real release open until the freeze waits on its name lock or pending submission.
      const publisher = createApp(createPluginsModule({ ...options, db: tx }).plugin);
      const publish = (path: string, body: unknown) =>
        accounts.request(publisher, "/api/plugins/" + path, { cookie: accounts.cookie, body });
      let published: Response;
      if (release === "approval") {
        const pending = await seedReviewCandidate(db, member, { packageName, resourceId, version: "2.0.0" });
        const { revision } = await reply(await consoleRequest("/" + resourceId));
        published = await publish("submissions/" + pending.id + "/approve", { ...pending.input, resourceRevision: revision });
      } else {
        const next = await preview("2.0.0");
        published = await publish("uploads/" + next.data.id + "/publish", next.body);
      }
      expect(await reply(published)).toMatchObject({ resourceId, number: 2 });
      const upload = send();
      const until = Date.now() + 3000;
      while (Date.now() < until) {
        const [lock] = await tx.execute(sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`);
        if (lock) return { upload };
        await Bun.sleep(10);
      }
      throw Error("Freeze did not wait for the concurrent release");
    });
    expect((await reply(await upload, 409)).code).toBe("VERSION_NOT_NEW");
    expect(await pluginTestState(db).forArtifact(id)).toHaveLength(0);
    expect(await pluginTestState(db).artifacts(id)).toMatchObject([{ status: "invalid" }]);
  }, 10_000);
}

dbTest("expired console previews close immediately and cleanup retains published bytes", async () => {
  await using isolated = await temporaryDatabase(url!, admin!);
  const { preview, reconcile, consoleRequest } = await fixture(isolated.db);
  const state = pluginTestState(isolated.db);
  const pending = await preview();
  const id = pending.data.definition.artifactId;
  const ttl = Date.parse(pending.data.expiresAt) - Date.now();
  expect(ttl).toBeGreaterThan(29 * 60_000);
  expect(ttl).toBeLessThanOrEqual(30 * 60_000);
  const expired = { expiresAt: new Date(Date.now() - 1000) };
  await state.setArtifact(id, expired);
  expect((await reply(await pending.send(), 410)).code).toBe("UPLOAD_EXPIRED");
  await reconcile();
  expect((await state.artifacts(id))[0]?.status).toBe("uploading");

  const published = await preview();
  const version: PluginApprovalReply = await reply(await published.send());
  const old = { ...expired, createdAt: new Date(Date.now() - 25 * 60 * 60_000) };
  await state.setArtifact(id, old);
  await state.setArtifact(version.definition.artifactId, old);
  await reconcile();
  expect((await state.artifacts(id))[0]?.status).toBe("deleted");
  expect(await reply(await published.send())).toEqual(version);
  const path = "/" + version.resourceId + "/versions/" + version.id + "/file?path=host.mjs";
  expect(await reply(await consoleRequest(path))).toMatchObject({ text: "export function apply() {}" });
});

dbTest("a dependency withdrawn after preview blocks publication without claiming the package", async () => {
  await using f = await catalogFixture(memoryStore());
  const skills = f.domains.skill;
  const skill = await skills.create(f.actor, { key: "pinned", name: "Pinned", definition: { fixture: true } });
  const version = await skills.publishDraft(f.actor, skill.id, skill.revision);
  const { bytes, input } = await fixtureBundle("With skill", "1.0.0", [
    { kind: "skill", resourceId: skill.id, versionId: version.id },
  ]);
  const preview: PluginUploadPreview = await reply(await f.app.handle(uploadRequest(bytes, f.cookie)));
  await skills.withdraw(f.actor, skill.id, version.id, (await skills.get(f.actor, skill.id))!.revision);
  const result = await f.request(f.app, "/api/plugins/uploads/" + preview.id + "/publish", {
    cookie: f.cookie,
    body: {
      operationId: crypto.randomUUID(), artifactSha256: input.sha256, resourceRevision: null, name: preview.name, notes: "",
    },
  });
  expect((await reply(result, 422)).code).toBe("PLUGIN_DEPENDENCY_UNAVAILABLE");
  expect(await pluginTestState(f.db).ownersByName(input.packageName)).toEqual([]);
  expect((await reply(await f.app.handle(uploadRequest(bytes, f.cookie)), 422)).code).toBe("PLUGIN_DEPENDENCY_UNAVAILABLE");
});
