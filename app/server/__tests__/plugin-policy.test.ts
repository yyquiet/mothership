import { pluginTestState } from "@mothership/plugins/testing";
import { enterpriseFixture } from "./enterprise-fixture";
import { pluginAgentFixture } from "./plugin-agent-fixture";
import { test, expect } from "bun:test";
import { catalogFixture, digest, testUrl } from "./plugin-catalog-fixture";

test.skipIf(!testUrl)("默认安装只改变已授权成员的当前目标，修订冲突和越权写入不改变策略", async () => {
  await using f = await catalogFixture();
  const path = `/api/plugins/${f.entry.id}`;
  const set = (forceInstall: boolean, revision: number, cookie = f.cookie) =>
    f.request(f.app, path + "/force-install", { cookie, method: "PATCH", body: { forceInstall, revision } });
  const required = async () => (await (await f.runtimeRequest("/required")).json()).data;
  const rev = await f.revision();
  expect((await f.store.get(f.actor, f.entry.id))?.forceInstall).toBe(false);
  expect((await set(true, rev, await f.signInMember())).status).toBe(403);
  expect((await (await set(true, rev)).json()).data).toMatchObject({ forceInstall: true, revision: rev + 1 });
  expect((await set(false, rev)).status).toBe(409);
  expect((await (await set(true, rev + 1)).json()).data.revision).toBe(rev + 1);
  expect((await required()).items).toEqual([]);
  await f.setGrants([f.scope.organizationId]);
  expect(await required()).toEqual({ workspaceId: f.workspace.workspaceId, instanceId: f.workspace.instanceId,
    items: [{ resourceId: f.entry.id, versionId: f.v1.id, name: f.v1.name, packageVersion: f.definition.packageVersion, sha256: f.definition.sha256 }] });
  const draft = await f.store.saveDraft(f.actor, f.entry.id, { name: "New", definition: f.definition, revision: await f.revision() });
  const next = await f.store.publishDraft(f.actor, f.entry.id, draft.revision);
  await f.store.withdraw(f.actor, f.entry.id, f.v1.id, await f.revision());
  expect((await required()).items).toEqual([{ resourceId: f.entry.id, versionId: next.id, name: "New",
    packageVersion: f.definition.packageVersion, sha256: f.definition.sha256 }]);
  await f.store.withdraw(f.actor, f.entry.id, next.id, await f.revision());
  expect((await required()).items).toEqual([]);
  expect((await set(false, await f.revision())).status).toBe(200);
  const history = await f.request(f.app, path + "/history", { cookie: f.cookie });
  expect((await history.json()).data.filter((e: { operation: string }) => e.operation === "forceInstall"))
    .toMatchObject([{ details: { forceInstall: false } }, { details: { forceInstall: true } }]);
  f.runtime("denied");
  expect((await f.runtimeRequest("/required")).status).toBe(403);
}, 30000);

test.skipIf(!testUrl)(
  "exact installed versions survive publication updates and distinguish grant, withdrawal and failures",
  async () => {
    await using f = await catalogFixture();
    expect((await (await f.runtimeRequest("/context")).json()).data).toEqual(f.workspace);
    const items = [{ resourceId: f.entry.id, versionId: f.v1.id }];
    const body = { format: 1, generation: 8, requestDigest: digest(JSON.stringify(items)), items };
    const decision = async () => (await (await f.runtimeRequest("/policy", body)).json()).data;
    expect(await decision()).toMatchObject({
      generation: 8,
      complete: true,
      items: [{ ...items[0], allowed: false, reason: "organization" }],
    });
    await f.setGrants(null);
    const draft = await f.store.saveDraft(f.actor, f.entry.id, {
      name: "New",
      definition: f.definition,
      revision: await f.revision(),
    });
    const current = await f.store.publishDraft(f.actor, f.entry.id, draft.revision);
    expect((await decision()).items[0].allowed).toBe(true);
    await f.store.withdraw(f.actor, f.entry.id, current.id, await f.revision());
    expect((await (await f.runtimeRequest("/catalog")).json()).data).toEqual([]);
    expect((await decision()).items[0].allowed).toBe(true);
    expect((await (await f.runtimeRequest("/catalog/" + f.entry.id + "/versions")).json()).data).toMatchObject([
      { versionId: current.id, current: true, reason: "withdrawn" },
      { versionId: f.v1.id, current: false, reason: "allowed" },
    ]);
    expect((await f.runtimeRequest("/catalog/" + f.entry.id.toUpperCase() + "/versions")).status).toBe(200);
    await f.store.setEnabled(f.actor, f.entry.id, false, await f.revision());
    expect((await decision()).items[0].reason).toBe("unavailable");
    expect((await f.runtimeRequest("/policy", { ...body, items: [...items, ...items] })).status).toBe(422);
    expect((await f.runtimeRequest("/policy", { ...body, requestDigest: "a".repeat(64) })).status).toBe(422);
    for (const invalid of [
      { ...body, generation: -1 },
      { ...body, generation: 2147483648 },
      { ...body, generation: "1" },
      { ...body, items: [{ resourceId: f.entry.id }] },
      {
        ...body,
        items: Array.from({ length: 129 }, () => ({ resourceId: crypto.randomUUID(), versionId: crypto.randomUUID() })),
      },
    ]) {
      expect((await f.runtimeRequest("/policy", invalid)).status).toBe(422);
    }
    const history = (await (await f.runtimeRequest("/catalog/" + f.entry.id + "/versions")).json()).error;
    expect(history).toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
    f.runtime(null);
    expect((await f.runtimeRequest("/context")).status).toBe(401);
    expect((await f.runtimeRequest("/policy", body)).status).toBe(401);
    f.runtime("denied");
    expect((await (await f.runtimeRequest("/context")).json()).error).toMatchObject({ code: "PLUGIN_WORKSPACE_DENIED" });
    expect((await (await f.runtimeRequest("/policy", body)).json()).error).toMatchObject({ code: "PLUGIN_WORKSPACE_DENIED" });
    f.offline();
    expect((await f.runtimeRequest("/policy", body)).status).toBe(503);
  },
  30000,
);

test.skipIf(!testUrl)(
  "account, organization and member suspension each return an explicit workspace denial",
  async () => {
    await using f = await catalogFixture();
    for (const path of [
      "/api/users/" + f.workspace.userId,
      "/api/organizations/" + f.scope.organizationId,
      "/api/organizations/" + f.scope.organizationId + "/members/" + f.scope.memberId,
    ]) {
      const patch = (active: boolean) =>
        f.request(f.identity.plugin, path, { method: "PATCH", cookie: f.cookie, body: { active } });
      expect((await patch(false)).status).toBe(200);
      const response = await f.runtimeRequest("/catalog");
      expect(response.status).toBe(403);
      expect((await response.json()).error).toMatchObject({ code: "PLUGIN_WORKSPACE_DENIED" });
      expect((await (await f.runtimeRequest("/context")).json()).error).toMatchObject({
        code: "PLUGIN_WORKSPACE_DENIED",
        details: { binding: { workspaceId: f.workspace.workspaceId, instanceId: f.workspace.instanceId } },
      });
      expect((await patch(true)).status).toBe(200);
    }
  },
  30000,
);

test.skipIf(!testUrl)(
  "all four pinned enterprise domains constrain grants, downloads, impact and runtime policy",
  async () => {
    await using f = await catalogFixture();
    const pins = [];
    for (const kind of ["skill", "mcp", "knowledge", "agent"] as const) {
      const domain = f.domains[kind],
        resource = await domain.create(f.actor, { key: "pin", name: "Pin", definition: { fixture: true } });
      const version = await domain.publishDraft(f.actor, resource.id, resource.revision);
      await domain.setOrganizations(
        f.actor,
        resource.id,
        [f.scope.organizationId],
        (await domain.get(f.actor, resource.id))!.revision,
      );
      pins.push({ kind, resourceId: resource.id, versionId: version.id });
    }
    const draft = await f.store.saveDraft(f.actor, f.entry.id, {
      name: "Pinned",
      definition: { ...f.definition, dependencies: pins },
      revision: await f.revision(),
    });
    const v2 = await f.store.publishDraft(f.actor, f.entry.id, draft.revision);
    const change = async (organizationIds: string[] | null) =>
      f.request(f.app, "/api/plugins/" + f.entry.id + "/organizations", {
        cookie: f.cookie,
        method: "PATCH",
        body: { organizationIds, revision: await f.revision() },
      });
    expect((await change(null)).status).toBe(200);
    expect((await change([f.scope.organizationId])).status).toBe(200);
    await f.store.setForceInstall(f.actor, f.entry.id, true, await f.revision());
    const items = [{ resourceId: f.entry.id, versionId: v2.id }],
      body = { format: 1, generation: 2, requestDigest: digest(JSON.stringify(items)), items };
    for (const pin of pins) {
      const domain = f.domains[pin.kind];
      const grant = async (orgs: string[], userIds: string[] = []) =>
        domain.setOrganizations(f.actor, pin.resourceId, orgs, (await domain.get(f.actor, pin.resourceId))!.revision, userIds);
      const impact = await f.mod.dependencyImpact(f.actor, pin.kind, [pin.versionId], { organizationIds: [] });
      expect(impact).toMatchObject([
        { kind: "plugin", versionId: v2.id, reason: "organization", organizationIds: [f.scope.organizationId] },
      ]);
      await grant([]);
      expect((await (await f.runtimeRequest("/required")).json()).data.items).toEqual([]);
      const policy = await f.runtimeRequest("/policy", body);
      expect((await policy.json()).data).toMatchObject({ items: [{ reason: "dependency", allowed: false }] });
      expect((await f.runtimeRequest("/catalog/" + f.entry.id + "/versions/" + v2.id + "/download")).status).toBe(404);
      await grant([], [f.workspace.userId]);
      expect((await (await f.runtimeRequest("/policy", body)).json()).data).toMatchObject({ items: [{ allowed: true }] });
      expect(await f.mod.dependencyImpact(f.actor, pin.kind, [pin.versionId], { organizationIds: [], userIds: [] }))
        .toMatchObject([{ versionId: v2.id, userIds: [f.workspace.userId] }]);
      await grant([f.scope.organizationId]);
    }
    expect((await (await f.runtimeRequest("/policy", body)).json()).data).toMatchObject({
      items: [{ reason: "allowed", allowed: true }],
    });
    const wrong = [{ resourceId: crypto.randomUUID(), versionId: v2.id }];
    expect(
      (await f.runtimeRequest("/policy", { ...body, items: wrong, requestDigest: digest(JSON.stringify(wrong)) }))
        .status,
    ).toBe(422);
    f.dependencyOffline();
    expect((await f.runtimeRequest("/policy", body)).status).toBe(503);
    expect((await f.runtimeRequest("/catalog")).status).toBe(503);
  },
  30000,
);

test.skipIf(!testUrl)(
  "workspace observations fence old generations and cannot write a different workspace",
  async () => {
    await using f = await catalogFixture();
    const report = {
      resourceId: f.entry.id,
      versionId: f.v1.id,
      generation: 4,
      operationId: crypto.randomUUID(),
      observed: "running",
      policy: "allowed",
      userEnabled: true,
    };
    const call = (body: unknown) => f.runtimeRequest("/receipts", body);
    const result = (await (await call(report)).json()).data;
    expect(result).toMatchObject({ ...report, workspaceId: f.workspace.workspaceId, source: "workspace-report" });
    const refreshed = (await (await call(report)).json()).data;
    expect(refreshed).toMatchObject({ ...report, id: result.id, instanceId: f.workspace.instanceId, fresh: true });
    expect(Date.parse(refreshed.observedAt)).toBeGreaterThanOrEqual(Date.parse(result.observedAt));
    const installed = async (instanceId: string) =>
      (
        await f.mod.browser(new Request("http://workbench.local/api/v1/workbench/plugins/installed"), {
          identity: { ...f.workspace, instanceId },
          verify: async () => true,
          issueProof: () => null,
        })
      ).json();
    await pluginTestState(f.db).ageReceipt(result.id, new Date(Date.now() - 240000));
    expect(await installed(f.workspace.instanceId)).toMatchObject([
      { fresh: false, observed: "unknown", policy: "unknown" },
    ]);
    expect((await (await call(report)).json()).data.fresh).toBe(true);
    const replacement = crypto.randomUUID();
    expect(await installed(replacement)).toMatchObject([{ fresh: false, observed: "unknown" }]);
    expect((await call({ ...report, generation: 3 })).status).toBe(409);
    expect((await call({ ...report, observed: "failed" })).status).toBe(409);
    expect((await call({ ...report, workspaceId: crypto.randomUUID() })).status).toBe(422);
    f.runtime({ ...f.workspace, instanceId: replacement });
    expect((await (await call({ ...report, generation: 1 })).json()).data).toMatchObject({
      id: result.id,
      instanceId: replacement,
      generation: 1,
    });
    f.runtime({ ...f.workspace, workspaceId: crypto.randomUUID() });
    expect((await (await call(report)).json()).data.id).not.toBe(result.id);
  },
  30000,
);

test("signed Host still bootstrapping or changing binding must retry without a revocation verdict", async () => {
  const { pluginRuntimeIdentity } = await import("../workbench/plugin-runtime");
  const { resourceKey } = await import("@mothership/sandboxes");
  const id = crypto.randomUUID(),
    secret = "test-only",
    request = new Request("http://localhost", { headers: { authorization: "Bearer " + resourceKey(secret, id) } });
  const lookup = pluginRuntimeIdentity(secret, {
    runtimeIdentity: async () => null,
    runtimeBinding: async () => {
      throw Error("must retry bootstrap");
    },
    runtimeScope: async () => ({ organizationId: crypto.randomUUID(), memberId: crypto.randomUUID() }),
  });
  await expect(lookup(request)).rejects.toThrow("Runtime identity not ready");
  const missing = pluginRuntimeIdentity(secret, {
    runtimeIdentity: async () => null,
    runtimeScope: async () => null,
    runtimeBinding: async () => null,
  });
  expect(await missing(request)).toBe("denied");
  expect(await missing(new Request("http://localhost"))).toBeNull();
  const binding = { instanceId: id, workspaceId: crypto.randomUUID() };
  const denied = pluginRuntimeIdentity(secret, {
    runtimeIdentity: async () => null,
    runtimeScope: async () => null,
    runtimeBinding: async (instance) => (instance === id ? { ...binding, memberActive: false } : null),
  });
  expect(await denied(request)).toEqual({ denied: binding });
  expect(
    await denied(
      new Request("http://localhost", { headers: { authorization: "Bearer " + resourceKey("wrong-key", id) } }),
    ),
  ).toBeNull();
  await expect(pluginRuntimeIdentity(secret, null)(request)).rejects.toThrow("Runtime unavailable");
});

test.skipIf(!testUrl)(
  "a versionless report cannot invent plugin resource IDs",
  async () => {
    await using f = await catalogFixture();
    const report = {
      resourceId: crypto.randomUUID(),
      versionId: null,
      userEnabled: false,
      policy: "unknown",
      observed: "missing",
      generation: 1,
      operationId: null,
    };
    expect((await f.runtimeRequest("/receipts", report)).status).toBe(422);
    expect((await f.runtimeRequest("/receipts", { ...report, resourceId: f.entry.id })).status).toBe(200);
  },
  30000,
);

test.skipIf(!testUrl)(
  "final plugin snapshot includes the real Agent's inner Skill across interleaved grants",
  async () => {
    await using f = await catalogFixture();
    await using owners = await pluginAgentFixture(f);
    const mcp = f.domains.mcp;
    const m = await mcp.create(f.actor, { key: "tool", name: "Tool", definition: { fixture: true } }),
      mv = await mcp.publishDraft(f.actor, m.id, m.revision);
    const grantMcp = async (on: boolean) =>
      mcp.setOrganizations(f.actor, m.id, on ? [f.scope.organizationId] : [], (await mcp.get(f.actor, m.id))!.revision);
    await grantMcp(true);
    const approve = await owners.approve([owners.agentPin, { kind: "mcp", resourceId: m.id, versionId: mv.id }]);
    expect(approve.status).toBe(200);
    const v = (await approve.json()).data,
      path = "/api/plugins/" + v.resourceId;
    expect(
      (await owners.write(path, "/organizations", "PATCH", { organizationIds: [], userIds: [f.workspace.userId] })).status,
    ).toBe(200);
    expect((await owners.write(path, "/enabled", "PATCH", { enabled: true })).status).toBe(200);
    const items = [{ resourceId: v.resourceId, versionId: v.id }];
    const policy = async () =>
      (await (
        await owners.call("/api/v1/runtime/plugins/policy", "POST", {
          format: 1,
          generation: 1,
          requestDigest: digest(JSON.stringify(items)),
          items,
        })
      ).json()).data;
    expect((await policy()).items[0].allowed).toBe(true);
    const interleave = async () => {
      await grantMcp(false);
      await owners.grantSkill(true);
      owners.beforeMcp(async () => {
        await owners.grantSkill(false);
        await grantMcp(true);
      });
    };
    await interleave();
    expect((await policy()).items[0]).toMatchObject({ allowed: false, reason: "dependency" });
    await interleave();
    expect(
      (await owners.call("/api/v1/runtime/plugins/catalog/" + v.resourceId + "/versions/" + v.id + "/download")).status,
    ).toBe(404);
  },
  30000,
);

test.skipIf(!testUrl)(
  "platform administrators read independent latest workspace reports for one resource",
  async () => {
    await using f = await catalogFixture();
    const path = "/api/plugins/" + f.entry.id + "/receipts";
    const get = (cookie: string) => f.request(f.app, path, { cookie });
    expect((await get(await f.signInMember())).status).toBe(403);
    const report = {
      resourceId: f.entry.id,
      versionId: f.v1.id,
      generation: 2,
      operationId: crypto.randomUUID(),
      observed: "running",
      policy: "allowed",
      userEnabled: true,
    };
    for (const workspaceId of [f.workspace.workspaceId, crypto.randomUUID()]) {
      f.runtime({ ...f.workspace, workspaceId });
      expect((await f.runtimeRequest("/receipts", report)).status).toBe(200);
    }
    const reply = await get(f.cookie);
    expect(reply.status).toBe(200);
    const rows = (await reply.json()).data;
    expect(rows.length).toBe(2);
    expect(new Set(rows.map((r: { workspaceId: string }) => r.workspaceId)).size).toBe(2);
    for (const row of rows) expect(row).toMatchObject({ source: "workspace-report", versionId: f.v1.id });
  },
  30000,
);

test.skipIf(!testUrl)("personal plugin and Agent grants intersect the same user's current knowledge organization", async () => {
  await using f = await catalogFixture();
  await using owners = await pluginAgentFixture(f);
  const { knowledge } = f.domains;
  const resource = await knowledge.create(f.actor, { key: "library", name: "Library", definition: { fixture: true } });
  const library = await knowledge.publishDraft(f.actor, resource.id, resource.revision);
  const policy = await knowledge.setOrganizations(f.actor, resource.id, [f.scope.organizationId], resource.revision + 1);
  const personal = { organizationIds: [], userIds: [f.workspace.userId] };
  const agent = (await (await owners.call("/api/agents", "POST", {
    key: "library-agent", name: "Library Agent",
    definition: { description: "Search", instructions: "Search", knowledge: [resource.id] },
  })).json()).data;
  const agentPath = "/api/agents/" + agent.id;
  const version = (await (await owners.write(agentPath, "/publish", "POST")).json()).data;
  expect((await owners.write(agentPath, "/organizations", "PATCH", personal)).status).toBe(200);
  const plugin = (await (await owners.approve([{ kind: "agent", resourceId: agent.id, versionId: version.id }])).json()).data;
  const pluginPath = "/api/plugins/" + plugin.resourceId;
  const check = await owners.write(pluginPath, "/grant-check", "POST", personal);
  expect((await check.json()).data.dependencyWarnings).toEqual([expect.stringContaining("Library")]);
  expect((await owners.write(pluginPath, "/organizations", "PATCH", personal)).status).toBe(200);
  expect((await owners.write(pluginPath, "/enabled", "PATCH", { enabled: true })).status).toBe(200);
  const exact = "/api/v1/runtime/plugins/catalog/" + plugin.resourceId + "/versions/" + plugin.id;
  expect((await owners.call(exact)).status).toBe(200);

  const other = await enterpriseFixture(f.db);
  const { token } = await (await f.request(f.identity.plugin, "/api/organizations/" + other.scope.organizationId + "/invitations", {
    cookie: f.cookie, body: { email: f.subscriber, role: "member" },
  })).json();
  const { id: memberId } = await (await f.request(f.identity.plugin, "/api/invitations/accept", {
    cookie: await f.signInMember(), body: { token },
  })).json();
  const second = { ...f.workspace, memberId, organizationId: other.scope.organizationId, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID() };
  owners.useWorkspace(second);
  expect((await owners.call(exact)).status).toBe(404);
  expect(await owners.agents.canUseKnowledge(second, version.id, library.id)).toBe(false);
  const expanded = await knowledge.setOrganizations(f.actor, resource.id, policy.organizationIds, policy.revision, personal.userIds);
  expect((await owners.call(exact)).status).toBe(200);
  await knowledge.setOrganizations(f.actor, resource.id, expanded.organizationIds, expanded.revision, []);
  expect((await owners.call(exact)).status).toBe(404);
  owners.useWorkspace(f.workspace);
  expect((await owners.call(exact)).status).toBe(200);
}, 30_000);
