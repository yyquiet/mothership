import { expect, test } from "bun:test";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { syncDirectorySources } from "@mothership/authorization";
import { createAgentsModule } from "@mothership/agents";
import { createDshResourceViewer } from "@mothership/dsh-integration";
import { createKnowledgeModule } from "@mothership/knowledge";
import { createSystemPublications } from "@mothership/publications";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;

/** Only the external engine is simulated. The runtime still negotiates the official MCP exchange. */
function upstream() {
  let calls = 0;
  let during: (() => Promise<void>) | undefined;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/v1/knowledge-bases/library") return Response.json({ success: true, data: { id: "library", name: "Library", tenant_id: 7 } });
    if (path.endsWith("/knowledge")) return Response.json({ success: true, data: [], total: 0 });
    if (path !== "/mcp/endpoint" || request.method !== "POST") return new Response(null, { status: 405 });
    const mcp = new Server({ name: "weknora", version: "1.0.0" }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(CallToolRequestSchema, async () => {
      calls++;
      await during?.();
      const result = { mode: "semantic", knowledge_base_ids: ["library"], results: [], marker: "verified-result" };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try { await mcp.connect(transport); return await transport.handleRequest(request); }
    finally { await mcp.close(); }
  } });
  return { calls: () => calls, during: (fn?: () => Promise<void>) => { during = fn; }, url: server.url,
    async [Symbol.asyncDispose]() { await server.stop(true); } };
}

test.skipIf(!url)("directory policy narrows mixed grants across the viewer, exact and mixed versions, and knowledge MCP", async () => {
  const { client } = openDatabase(url!);
  try {
    await using isolated = await temporaryDatabase(url!, client);
    const { db } = isolated;
    const a = await enterpriseFixture(db), b = await enterpriseFixture(db), c = await enterpriseFixture(db);
    const { actor, cookie, identity, request } = a;
    const organizationIds = [a.scope.organizationId, b.scope.organizationId, c.scope.organizationId];
    const other = await request(identity.plugin, `/api/organizations/${c.scope.organizationId}/invitations`, {
      cookie, body: { email: "other@example.test", role: "member" },
    });
    const accepted = await request(identity.plugin, "/api/invitations/accept", {
      body: { token: (await other.json()).token, name: "Other", password: "fourth fixture user" },
    });
    expect(accepted.status).toBe(200);
    const scopes = [a.scope, b.scope, c.scope, { ...c.scope, memberId: (await accepted.json()).id as string }];
    const members = await Promise.all(scopes.map(async scope => (await identity.activeMember(scope.organizationId, scope.memberId))!));
    const users = members.map((row, index) => ({ externalUserId: String(index), userId: row.userId }));
    await using native = upstream();
    let agents: ReturnType<typeof createAgentsModule>;
    const knowledge = createKnowledgeModule({ db, identity,
      dependencyReferences: (...args) => agents.dependencyReferences(...args),
      config: { baseURL: native.url, frontendURL: native.url, key: "test-key", instanceId: "local", mcp: { endpointId: "endpoint", token: "test-token" } },
      access: async request => scopes.find(scope => request.headers.get("authorization") === "Bearer " + scope.memberId) ?? null });
    const { service } = knowledge;
    const skills = createSystemPublications<object>({ db, identity, kind: "skill" });
    agents = createAgentsModule({ db, identity, skills, knowledge, mcp: createSystemPublications<object>({ db, identity, kind: "mcp" }) });
    const app = createApp(identity.plugin, knowledge.plugin, agents.plugin);
    const viewer = createDshResourceViewer({ identity, knowledge, agents,
      models: { workspaceCatalog: async () => [], personalUsage: async () => { throw new Error("unused"); } },
      skills: { current: async () => [], previewVersion: async () => { throw new Error("unused"); } }, mcp: { current: async () => [] } });
    const provider = { id: crypto.randomUUID(), digest: "a".repeat(64), generation: "1", directory: true, knowledgePolicy: true };
    const activate = (active = [provider]) => db.transaction(tx => syncDirectorySources(tx, active));
    await activate();
    const entry = await service.associate(actor, { knowledgeBaseId: "library", requestId: crypto.randomUUID() });
    const enabled = await service.setEnabled(actor, entry.id, true, entry.revision);
    const versionId = entry.currentVersionId!;
    const original = await service.setOrganizations(actor, entry.id, organizationIds.slice(0, 2), enabled.revision, [users[2]!.userId]);
    const draft = (await (await request(app, "/api/agents", { cookie, body: { key: "directory-agent", name: "Directory Agent",
      definition: { description: "Knowledge agent", instructions: "Search the library", knowledge: [entry.id] } } })).json()).data;
    const agentPath = "/api/agents/" + draft.id;
    const agentVersion = (await (await request(app, agentPath + "/publish", { cookie, body: { revision: draft.revision } })).json()).data;
    const agentEntry = (await (await request(app, agentPath, { cookie })).json()).data;
    expect((await request(app, agentPath + "/organizations", { cookie, method: "PATCH",
      body: { revision: agentEntry.revision, organizationIds: null } })).status).toBe(200);
    const skill = await skills.create(actor, { key: "example", name: "Independent", definition: {} });
    const version = await skills.publishDraft(actor, skill.id, skill.revision);
    await skills.setOrganizations(actor, skill.id, null, (await skills.get(actor, skill.id))!.revision);
    const directory = "/api/enterprise-directories/" + provider.id, base = `/api/knowledge/${entry.id}/group-policy`;
    const snapshot = { revision: 1, expiresAt: new Date(Date.now() + 60000).toISOString(), users,
      departments: [{ departmentId: "sales", name: "Sales", organizationId: a.scope.organizationId, externalUserIds: ["0", "1"] }],
      groups: [{ groupId: "sales", name: "Sales", organizationIds, externalUserIds: ["0", "2", "3"] }] };
    const upload = (value: unknown, who = cookie, generation = "1") => request(app, directory + "/snapshot",
      { cookie: who, method: "PUT", body: { generation, snapshot: value } });
    const condition = { sourceId: provider.id, kind: "group", externalId: "sales" };
    const proposal = { revision: original.revision, policy: condition };
    const preview = async (body: object) => {
      const result = await request(app, base + "/preview", { cookie, body });
      expect(result.status, await result.clone().text()).toBe(200);
      return (await result.json()).data;
    };
    const apply = (body: object, previewId: string) => request(app, base, { method: "PUT", cookie, body: { ...body, previewId } });
    const run = (id: string) => request(app, "/api/v1/runtime/knowledge/" + versionId, {
      bearer: id, headers: { Accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "search_knowledge", arguments: { query: "example" } } } });
    const check = async (...allowed: boolean[]) => {
      for (const [index, scope] of scopes.entries()) {
        const ok = allowed[index]!;
        const context = { actor: { userId: users[index]!.userId, email: "", platformAdmin: false }, scope, workbench: { source: "cloud" as const, name: "云端工作台" }, workspaceId: crypto.randomUUID() };
        const view = (path: string) => viewer(new Request("http://localhost/api/v1/workbench/resources/" + path), context);
        const catalog = await view("catalog");
        expect(catalog.status).toBe(200);
        expect((await catalog.text()).includes(versionId)).toBe(ok);
        expect((await view(`items/${entry.id}?versionId=${versionId}`)).status).toBe(ok ? 200 : 404);
        expect(!!await knowledge.policyVisible(scope, versionId)).toBe(ok);
        expect(await agents.canUseKnowledge(scope, agentVersion.id, versionId)).toBe(ok);
        expect((await service.store.visibleHistory(scope, entry.id))).toHaveLength(Number(ok));
        const mixed = await skills.authorizedVersions(scope, [versionId, version.id]);
        expect(mixed.some(row => row.versionId === version.id)).toBe(true);
        expect(mixed.some(row => row.versionId === versionId)).toBe(ok);
        const count = native.calls(), response = await run(scope.memberId);
        expect(response.status).toBe(ok ? 200 : 403);
        expect((await response.text()).includes("verified-result")).toBe(ok);
        expect(native.calls() - count).toBe(Number(ok));
      }
    };
    const memberCookie = await a.signInMember();
    expect((await upload(snapshot, memberCookie)).status).toBe(403);
    expect((await request(app, base + "/preview", { cookie: memberCookie, body: proposal })).status).toBe(403);
    expect((await request(app, "/api/users/" + users[1]!.userId + "/enterprise-groups", { cookie: memberCookie })).status).toBe(403);
    expect((await request(app, directory + "/freeze", { cookie: memberCookie, body: { generation: "1" } })).status).toBe(403);
    expect((await request(app, directory + "/snapshot", { cookie, method: "PUT", headers: { Origin: "https://foreign.invalid" },
      body: { snapshot, generation: "1" } })).status).toBe(403);
    expect((await upload({ ...snapshot, sourceId: crypto.randomUUID() })).status).toBe(422);
    expect((await upload(snapshot, cookie, "old")).status).toBe(409);
    const imported = await upload(snapshot);
    expect(imported.status, await imported.clone().text()).toBe(200);
    expect((await upload(snapshot)).status).toBe(200);
    expect((await upload({ ...snapshot, groups: [] })).status).toBe(409);
    const groups = (await (await request(app, "/api/users/" + users[0]!.userId + "/enterprise-groups", { cookie })).json()).data;
    expect(groups[0].items).toHaveLength(2);
    await check(true, true, true, false);
    const review = await preview(proposal);
    expect(review.references).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: draft.id })]));
    expect(review.lost.map((row: { userId: string }) => row.userId)).toContain(users[1]!.userId);
    expect(review.gained).toHaveLength(0);
    expect((await apply(proposal, review.previewId)).status).toBe(200);
    expect((await apply(proposal, review.previewId)).status).toBe(409);
    await check(true, false, true, false);
    // 同摘要重新激活只更新代次。原有目录和知识库条件仍然收窄基础授权，旧预览必须重做。
    const prior = await preview({ ...proposal, policy: null });
    const restarted = { ...provider, generation: "2", configRevision: 1 };
    await activate([restarted]);
    await check(true, false, true, false);
    expect((await apply({ ...proposal, policy: null }, prior.previewId)).status).toBe(409);
    const state = (await (await request(app, base, { cookie })).json()).data;
    expect(state.available).toBe(true);
    expect(state.policy).not.toHaveProperty("configRevision");
    expect(state.options[0]).not.toHaveProperty("configRevision");
    expect(review.choice).not.toHaveProperty("configRevision");
    await activate([]);
    await check(false, false, false, false);
    await activate([{ ...provider, digest: "b".repeat(64) }]);
    expect(await knowledge.visible(a.scope, versionId)).toBeNull();
    await activate();
    const stale = await preview({ ...proposal, policy: null });
    snapshot.groups[0]!.externalUserIds.push("1");
    snapshot.revision++;
    expect((await upload(snapshot)).status).toBe(200);
    expect((await apply({ ...proposal, policy: null }, stale.previewId)).status).toBe(409);
    await check(true, true, true, false);
    const narrower = await service.setOrganizations(actor, entry.id, organizationIds.slice(0, 2), original.revision, []);
    await check(true, true, false, false);
    // Restoring a suspended account or rejoining the same membership cannot replay the previous projection.
    for (const active of [false, true]) {
      expect((await request(identity.plugin, "/api/users/" + users[1]!.userId, {
        method: "PATCH", cookie, body: { active },
      })).status).toBe(200);
      expect(await knowledge.visible(b.scope, versionId)).toBeNull();
    }
    const org = "/api/organizations/" + b.scope.organizationId;
    const rejoin = async () => {
      const deleted = await request(identity.plugin, org + "/members/" + b.scope.memberId, {
        method: "DELETE", cookie, body: { generation: members[1]!.generation },
      });
      expect(deleted.status).toBe(200);
      const invitation = await request(identity.plugin, org + "/invitations", { cookie, body: { email: b.subscriber, role: "member" } });
      const token = (await invitation.json()).token;
      expect((await b.request(identity.plugin, "/api/invitations/accept", { cookie: await b.signInMember(), body: { token } })).status).toBe(200);
    };
    snapshot.revision++;
    expect((await upload(snapshot)).status).toBe(200);
    expect(await knowledge.visible(b.scope, versionId)).not.toBeNull();
    await rejoin();
    expect(await knowledge.visible(b.scope, versionId)).toBeNull();
    expect((await upload(snapshot)).status).toBe(200);
    expect(await knowledge.visible(b.scope, versionId)).toBeNull();
    const freeze = async () => { expect((await request(app, directory + "/freeze", { cookie, body: { generation: "1" } })).status).toBe(200); };
    native.during(freeze);
    const denied = await run(a.scope.memberId);
    expect(await denied.text()).not.toContain("verified-result");
    native.during();
    expect((await upload(snapshot)).status).toBe(200);
    expect(await knowledge.visible(a.scope, versionId)).toBeNull();
    expect((await upload({ ...snapshot, revision: 4, users: [...users, users[0]] })).status).toBe(422);
    expect(await knowledge.visible(a.scope, versionId)).toBeNull();
    expect((await upload({ ...snapshot, revision: 4, expiresAt: new Date(Date.now() + 500).toISOString() })).status).toBe(200);
    expect((await upload(snapshot)).status).toBe(409);
    expect(await knowledge.visible(a.scope, versionId)).not.toBeNull();
    await Bun.sleep(550);
    expect(await knowledge.visible(a.scope, versionId)).toBeNull();
    const unbind = { policy: null, revision: narrower.revision };
    const restore = await preview(unbind);
    expect(restore.gained.map((row: { userId: string }) => row.userId)).toContain(users[1]!.userId);
    expect((await apply(unbind, restore.previewId)).status).toBe(200);
    expect(await knowledge.visible(a.scope, versionId)).not.toBeNull();
    // The identically named department only applies in A. A newer snapshot can unmap A without removing its ACL.
    const fresh = { ...snapshot, revision: 5 };
    expect((await upload(fresh)).status).toBe(200);
    const department = { revision: narrower.revision, policy: { ...condition, kind: "department" } };
    expect((await apply(department, (await preview(department)).previewId)).status).toBe(200);
    expect(await knowledge.visible(a.scope, versionId)).not.toBeNull();
    expect(await knowledge.visible(b.scope, versionId)).toBeNull();
    const removed = { ...fresh, revision: 6, departments: [], groups: [], users: [] };
    expect((await upload(removed)).status).toBe(200);
    expect(await knowledge.visible(a.scope, versionId)).toBeNull();
    const directorySummary = async () => (await (await request(app, "/api/enterprise-directories", { cookie })).json()).data[0];
    expect((await directorySummary()).resources).toEqual([entry.id]);
    await service.remove(actor, entry.id, narrower.revision);
    expect((await directorySummary()).resources).toEqual([]);
    await knowledge.close();
  } finally { await client.end(); }
}, 30000);
