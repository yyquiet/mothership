import { expect, test } from "bun:test";
import { createPluginsModule } from "@mothership/plugins";
import { normalizePluginSourceCode } from "@mothership/plugins/source-code";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { type ObjectStore, ObjectStoreError } from "@mothership/oss";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";
import { fixtureBundle } from "./plugin-upload-fixture";

const base = process.env.MOTHERSHIP_TEST_DATABASE_URL;

test.skipIf(!base)("private Git sources freeze with the upload, survive publication and stay outside member catalogs", async () => {
  const admin = openDatabase(base!).client;
  try {
    await using isolated = await temporaryDatabase(base!, admin);
    const accounts = await enterpriseFixture(isolated.db);
    const author = { ...accounts.scope, userId: (await accounts.identity.directory.member(accounts.scope))!.userId,
      workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID() };
    const objects = new Map<string, Uint8Array>();
    const store: ObjectStore = {
      async put(key, body, options) {
        const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
        objects.set(key, bytes); return { size: bytes.length, contentType: options.contentType };
      },
      async read(key) {
        const bytes = objects.get(key);
        if (!bytes) throw new ObjectStoreError("missing", "missing");
        return { body: new Response(Buffer.from(bytes)).body!, metadata: { size: bytes.length, contentType: "application/gzip" } };
      },
      async *list(prefix) { for (const key of objects.keys()) if (key.startsWith(prefix)) yield key; },
      async head(key) { const bytes = objects.get(key); return bytes ? { size: bytes.length, contentType: "application/gzip" } : null; },
      async delete(key) { objects.delete(key); }, close() {},
    };
    const mod = createPluginsModule({ db: isolated.db, identity: accounts.identity, compatibility: pluginCompatibility,
      objectStore: store, verifyUploadProof: async () => true, resolveRuntime: async () => author });
    const app = createApp(accounts.identity.plugin, mod.plugin);
    const context = { identity: author, verify: async () => true, issueProof: () => crypto.randomUUID() };
    const browser = (path: string, body?: unknown, who = context) => mod.browser(
      new Request("http://workbench.local/api/v1/workbench/plugins/" + path, { method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), who);
    const { bytes, input } = await fixtureBundle();
    const sources = [{ projectId: "installed/" + input.packageName, packageName: input.packageName,
      repository: "https://member:secret@git.example.com/private/helper.git?access_token=secret", directory: ".",
      commit: "a".repeat(40), branch: "main", remote: "origin/main", git: "available", worktree: "dirty",
      push: "not-pushed", checkedAt: "2026-12-09T02:00:00.000Z" }];
    const intentInput = { ...input, sourceCode: sources };
    const intentResponse = await browser("upload-intents", intentInput);
    expect(intentResponse.status).toBe(201);
    const intent = await intentResponse.json();
    expect((await browser("upload-intents", { ...intentInput, sourceCode: [{ ...sources[0], commit: "b".repeat(40) }] })).status).toBe(409);
    const uploaded = await app.handle(new Request("http://localhost/api/v1/runtime/plugins/uploads/" + intent.id,
      { method: "PUT", headers: { authorization: "PluginUpload " + intent.token }, body: Buffer.from(bytes) }));
    expect(uploaded.status).toBe(200);
    const submission = (await uploaded.json()).data;
    expect(submission.sourceCode).toEqual(normalizePluginSourceCode(sources));
    expect(submission.definition).not.toHaveProperty("sourceCode");
    expect(JSON.stringify(submission)).not.toContain("secret");
    const other = await enterpriseFixture(isolated.db);
    const outside = { ...author, ...other.scope, userId: (await other.identity.directory.member(other.scope))!.userId };
    expect((await browser("submissions/" + submission.id, undefined, { ...context, identity: outside })).status).toBe(404);
    expect((await browser("submissions", undefined, { ...context, identity: { ...author, userId: outside.userId } })).status).toBe(403);
    const consoleRequest = (path: string, method = "GET", body?: unknown, cookie = accounts.cookie) =>
      accounts.request(app, "/api/plugins" + path, { method, body, cookie });
    const reviewed = await consoleRequest("/submissions/" + submission.id + "/approve", "POST", {
      submissionId: submission.id, submissionRevision: 1, resourceRevision: null,
      artifactSha256: input.sha256, operationId: crypto.randomUUID(),
    });
    expect(reviewed.status).toBe(200);
    const version = (await reviewed.json()).data;
    expect(version.definition).not.toHaveProperty("sourceCode");
    const route = "/" + version.resourceId + "/versions/" + version.id + "/source-code";
    expect((await consoleRequest(route, "GET", undefined, "")).status).toBe(401);
    expect((await consoleRequest(route, "GET", undefined, await accounts.signInMember())).status).toBe(403);
    expect((await (await consoleRequest(route)).json()).data).toEqual(normalizePluginSourceCode(sources));
    expect((await consoleRequest("/" + crypto.randomUUID() + "/versions/" + version.id + "/source-code")).status).toBe(404);
    const current = (await (await consoleRequest("/" + version.resourceId)).json()).data;
    const granted = (await (await consoleRequest("/" + version.resourceId + "/organizations", "PATCH",
      { revision: current.revision, organizationIds: [author.organizationId] })).json()).data;
    expect((await consoleRequest("/" + version.resourceId + "/enabled", "PATCH", { revision: granted.revision, enabled: true })).status).toBe(200);
    const catalog = await browser("catalog");
    expect(catalog.status).toBe(200);
    const entries = await catalog.json();
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain("git.example.com");
    expect(JSON.stringify(entries)).not.toContain("sourceCode");
    expect(await (await browser("submissions/" + submission.id)).json()).toMatchObject({ sourceCode: normalizePluginSourceCode(sources) });
  } finally { await admin.end(); }
});
