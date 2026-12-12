import { createSkillsModule } from "@mothership/skills";
import { pluginAgentFixture } from "./plugin-agent-fixture";
import { expect, test } from "bun:test";
import { createS3ObjectStore } from "@mothership/oss";
import type { PluginDefinition } from "@mothership/plugins/contracts";
import type { SystemPublicationEvent, SystemResourceEntry } from "@mothership/publications/contracts";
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
    const unsupported = await call("", "DELETE", { revision: await f.revision() });
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get("Allow")).toBe("GET");
    expect((await unsupported.json()).error.code).toBe("METHOD_NOT_ALLOWED");
    for (const [method, suffix] of [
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

test.skipIf(!testUrl)(
  "grant, enable and version writes preserve independent state and reject stale and unprivileged requests",
  async () => {
    await using f = await catalogFixture();
    const path = "/api/plugins/" + f.entry.id;
    const read = async (): Promise<SystemResourceEntry<PluginDefinition>> => (await (await f.request(f.app, path, { cookie: f.cookie })).json()).data;
    const write = (method: string, suffix: string, body: unknown, cookie?: string) =>
      f.request(f.app, path + suffix, { method, body, cookie });
    const current = await read();
    const draft = await f.store.saveDraft(f.actor, current.id, {
      name: current.name, definition: { ...f.definition, packageVersion: "1.1.0" }, revision: current.revision,
    });
    const v2 = await f.store.publishDraft(f.actor, current.id, draft.revision);
    const initial = await read();
    const versionPath = `/versions/${v2.id}`;
    const orgAdminEmail = `org-admin-${crypto.randomUUID()}@example.test`;
    const password = "unique integration password";
    const invite = await f.request(f.identity.plugin, `/api/organizations/${f.scope.organizationId}/invitations`, {
      cookie: f.cookie, body: { email: orgAdminEmail, role: "admin" },
    });
    expect(invite.ok).toBe(true);
    const { token } = await invite.json();
    const accepted = await f.request(f.identity.plugin, "/api/invitations/accept", { body: { token, name: "Org admin", password } });
    expect(accepted.ok).toBe(true);
    const signedIn = await f.request(f.identity.plugin, "/api/auth/sign-in/email", { body: { email: orgAdminEmail, password } });
    expect(signedIn.ok).toBe(true);
    const orgAdmin = signedIn.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
    const member = await f.signInMember();
    for (const [method, suffix, input] of [
      ["PATCH", "/organizations", { organizationIds: null }], ["PATCH", "/enabled", { enabled: false }],
      ["DELETE", versionPath, {}], ["POST", versionPath + "/restore", {}],
    ] as const) {
      for (const [cookie, status] of [[undefined, 401], [member, 403], [orgAdmin, 403]] as const) {
        expect((await write(method, suffix, { ...input, revision: initial.revision }, cookie)).status).toBe(status);
      }
    }
    expect(await read()).toEqual(initial);

    const grant = (organizationIds: string[] | null, revision: number) => write("PATCH", "/organizations", { organizationIds, revision }, f.cookie);
    const enable = (enabled: boolean, revision: number) => write("PATCH", "/enabled", { enabled, revision }, f.cookie);
    expect((await enable(false, initial.revision)).status).toBe(200);
    const disabled = await read();
    expect((await grant(null, initial.revision)).status).toBe(409);
    expect(await read()).toEqual(disabled);
    expect((await grant(null, disabled.revision)).status).toBe(200);
    const granted = await read();
    expect(granted).toMatchObject({ enabled: false, organizationIds: null, currentVersionId: v2.id, versions: initial.versions });
    expect((await (await f.runtimeRequest("/catalog")).json()).data).toEqual([]);
    expect((await enable(true, disabled.revision)).status).toBe(409);
    expect((await enable(true, granted.revision)).status).toBe(200);
    const enabled = await read();
    expect((await (await f.runtimeRequest("/catalog")).json()).data).toMatchObject([{ versionId: v2.id }]);

    expect((await write("DELETE", versionPath, { revision: granted.revision }, f.cookie)).status).toBe(409);
    expect((await write("DELETE", versionPath, { revision: enabled.revision }, f.cookie)).status).toBe(200);
    const withdrawn = await read();
    expect(withdrawn).toMatchObject({ enabled: true, organizationIds: null, currentVersionId: v2.id,
      versions: [{ id: v2.id, withdrawnAt: expect.any(String) }, { id: f.v1.id, withdrawnAt: null }] });
    expect((await (await f.runtimeRequest("/catalog")).json()).data).toEqual([]);
    expect((await f.runtimeRequest(`/catalog/${initial.id}/versions/${f.v1.id}`)).status).toBe(200);
    expect((await enable(false, withdrawn.revision)).status).toBe(200);
    const held = await read();
    expect((await write("POST", versionPath + "/restore", { revision: withdrawn.revision }, f.cookie)).status).toBe(409);
    expect((await write("POST", versionPath + "/restore", { revision: held.revision }, f.cookie)).status).toBe(200);
    const restored = await read();
    expect(restored).toMatchObject({ enabled: false, organizationIds: null, currentVersionId: v2.id, versions: initial.versions });
    expect((await grant([f.scope.organizationId], restored.revision)).status).toBe(200);
    expect(await read()).toMatchObject({ enabled: false, organizationIds: [f.scope.organizationId], currentVersionId: v2.id, versions: initial.versions });
    expect((await (await f.runtimeRequest("/catalog")).json()).data).toEqual([]);

    const history: SystemPublicationEvent[] = (await (await f.request(f.app, path + "/history", { cookie: f.cookie })).json()).data;
    expect(history.filter(({ operation }) => ["organizations", "enabled", "withdraw", "restore"].includes(operation))
      .map(({ operation, versionId, details }) => ({ operation, versionId, details }))).toMatchObject([
      { operation: "organizations", details: { actorEmail: f.actor.email, organizationIds: [f.scope.organizationId] } },
      { operation: "restore", versionId: v2.id, details: { actorEmail: f.actor.email, versionNumber: 2 } },
      { operation: "enabled", details: { enabled: false } },
      { operation: "withdraw", versionId: v2.id, details: { actorEmail: f.actor.email, versionNumber: 2 } },
      { operation: "enabled", details: { enabled: true } },
      { operation: "organizations", details: { actorEmail: f.actor.email, organizationIds: null } },
      { operation: "enabled", details: { enabled: false } },
    ]);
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
        const limits = { compressedBytes: 32, unpackedBytes: 128, fileBytes: 8, files: 1 };
        await using f = await catalogFixture(s3, limits);
        expect((await (await f.runtimeRequest("/limits")).json()).data).toEqual(limits);
        const rejected = await f.mod.browser(
          new Request("http://workbench.local/api/v1/workbench/plugins/upload-intents", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "Large",
              notes: "bytes",
              resourceId: null,
              packageName: "new",
              packageVersion: "1.0.0",
              sha256: f.definition.sha256,
              size: f.bytes.length,
              idempotencyKey: crypto.randomUUID(),
            }),
          }),
          { identity: f.workspace, verify: async () => true, issueProof: () => null },
        );
        expect(rejected.status).toBe(422);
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
        expect((await preview.json()).data).toMatchObject({ path: "untrusted.html", text: f.content });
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
      expect((await (await f.request(f.app, path, { cookie: f.cookie })).json()).data).toMatchObject({
        status: status === 422 ? "pending" : "published",
      });
    }
  },
  30000,
);

test.skipIf(!testUrl)(
  "real Agent inner Skill revocation warns on plugin grants and blocks runtime, withdrawal blocks approval",
  async () => {
    await using f = await catalogFixture();
    await using owners = await pluginAgentFixture(f);
    const { approve, agentPin, write, grantSkill, skillPath, skillVersion, revision, call } = owners;
    // Only the caller's connection can see this uncommitted Skill withdrawal of its organization grant.
    await f.db.transaction(async (tx) => {
      const localSkills = createSkillsModule({
        db: tx,
        identity: f.identity,
        artifactRoot: owners.artifactRoot,
        access: async () => f.scope,
      });
      const staged = await f.request(localSkills.plugin, skillPath + "/organizations", {
        cookie: f.cookie,
        method: "PATCH",
        body: { organizationIds: [], revision: await revision(skillPath) },
      });
      expect(staged.status).toBe(200);
      expect(
        await owners.agents.publishedForGrant(agentPin.versionId, {
          actor: f.actor,
          organizationIds: [f.scope.organizationId],
          connection: tx,
        }),
      ).toMatchObject({ dependencyWarnings: [expect.stringContaining("未覆盖")] });
    });
    await grantSkill(true);
    const first = await approve([agentPin]);
    expect(first.status).toBe(200);
    const v = (await first.json()).data,
      path = "/api/plugins/" + v.resourceId;
    const grants = { organizationIds: [f.scope.organizationId] };
    await grantSkill(false);
    const check = await call(path + "/grant-check", "POST", { ...grants, revision: await revision(path) });
    expect((await check.json()).data.dependencyWarnings).toHaveLength(1);
    expect((await write(path, "/organizations", "PATCH", grants)).status).toBe(200);
    expect((await write(path, "/enabled", "PATCH", { enabled: true })).status).toBe(200);
    expect((await write(path, "/versions/" + v.id, "DELETE")).status).toBe(200);
    expect((await write(path, "/versions/" + v.id + "/restore", "POST")).status).toBe(200);
    expect((await (await call(path)).json()).data.versions[0].withdrawnAt).toBeNull();
    const exact = "/api/v1/runtime/plugins/catalog/" + v.resourceId + "/versions/" + v.id;
    expect((await call(exact)).status).toBe(404);
    await grantSkill(true);
    expect((await call(exact)).status).toBe(200);
    expect((await write(skillPath, "/versions/" + skillVersion, "DELETE")).status).toBe(200);
    const pending = await f.pending([agentPin]),
      route = "/api/plugins/submissions/" + pending.submissionId;
    const before = (await (await call("/api/plugins")).json()).data.length;
    expect((await call(route + "/approve", "POST", pending)).status).toBe(422);
    expect((await (await call(route)).json()).data).toMatchObject({ status: "pending", resourceId: null });
    expect((await (await call("/api/plugins")).json()).data.length).toBe(before);
  },
  30000,
);
