import { afterAll, expect, test } from "bun:test";
import { createDshIntegration, createDshResourcePreferences, createDshResourceViewer } from "@mothership/dsh-integration";
import type { DshResourceCatalog } from "@mothership/dsh-integration/contracts";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("resource preferences persist, isolate members, reject stale writes and roll back denied transactions", async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const f = await enterpriseFixture(isolated.db);
  const cloud = { ...f.scope, workspaceSource: "cloud" as const, workspaceId: crypto.randomUUID() };
  const create = createDshResourcePreferences;
  const preferences = create({ db: isolated.db });
  const resourceId = crypto.randomUUID();
  const verify = async () => true;
  expect((await preferences.list(cloud)).get(resourceId)).toBeUndefined();
  expect(await preferences.set(cloud, resourceId, false, 0, verify)).toEqual({ enabled: false, revision: 1 });
  expect((await create({ db: isolated.db }).list(cloud)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
  expect((await preferences.list({ ...cloud, memberId: crypto.randomUUID() })).size).toBe(0);
  await expect(preferences.set(cloud, resourceId, true, 0, verify)).rejects.toMatchObject({ status: 409 });
  await expect(preferences.set(cloud, resourceId, true, 1, async () => false)).rejects.toMatchObject({ status: 403 });
  expect((await preferences.list(cloud)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
  const local = { ...cloud, workspaceSource: "local" as const };
  const second = { ...local, workspaceId: crypto.randomUUID() };
  expect((await preferences.list(local)).size).toBe(0);
  const writes = await Promise.allSettled([local, local, second].map(target =>
    preferences.set(target, resourceId, false, 0, verify)));
  expect(writes.filter(item => item.status === "fulfilled")).toHaveLength(2);
  expect(writes.find(item => item.status === "rejected")).toMatchObject({ reason: { status: 409 } });
  await preferences.set(local, resourceId, true, 1, verify);
  expect((await preferences.list(second)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
  let checks = 0;
  await expect(preferences.set(cloud, resourceId, true, 1, async () => ++checks === 1)).rejects.toMatchObject({ status: 403 });
  expect((await preferences.list(cloud)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
  const concurrent = await Promise.allSettled([
    preferences.set(cloud, resourceId, true, 1, verify), preferences.set(cloud, resourceId, false, 1, verify),
  ]);
  expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(concurrent.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
  expect((await preferences.list(cloud)).get(resourceId)?.revision).toBe(2);
});

test.skipIf(!database)("browser preference writes validate direct grants, payloads and the original live identity", async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const f = await enterpriseFixture(isolated.db);
  const cloud = { ...f.scope, workspaceSource: "cloud" as const, workspaceId: crypto.randomUUID() };
  const actor = (await f.identity.actor(new Headers({ Cookie: await f.signInMember() })))!;
  const id = crypto.randomUUID(), versionId = crypto.randomUUID();
  const resource = { resource: { id, key: "handbook", name: "产品手册" }, version: { id: versionId, number: 1, definition: {} } };
  let granted = true, valid = true;
  const preferences = createDshResourcePreferences({ db: isolated.db });
  const handle = createDshResourceViewer({ identity: f.identity, preferences,
    models: { workspaceCatalog: async () => [], personalUsage: async () => { throw new Error("unused"); } },
    skills: { current: async () => [], previewVersion: async () => { throw new Error("unused"); } },
    mcp: { current: async () => [] }, knowledge: { current: async () => granted ? [resource] : [] }, agents: { roster: async () => [] },
  });
  const context = { actor, scope: f.scope, workspaceId: cloud.workspaceId, workbench: { source: "cloud" as const, name: "云端工作台" }, verify: async () => valid };
  const send = (body: unknown, query = "") => handle(new Request(`https://workspace.test/api/v1/workbench/resources/items/${id}/preference${query}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), context);
  expect((await send({ enabled: false, revision: 0 })).status).toBe(200);
  const catalog = await (await handle(new Request("https://workspace.test/api/v1/workbench/resources/catalog"), context)).json() as DshResourceCatalog;
  expect(catalog.resources[0]).toMatchObject({ id, kind: "knowledge", preference: { enabled: false, revision: 1 } });
  expect((await send({ enabled: true, revision: 0 })).status).toBe(409);
  for (const body of [{ enabled: "false", revision: 1 }, { enabled: true, revision: -1 }, { enabled: true, revision: 1, memberId: "other" }])
    expect((await send(body)).status).toBe(422);
  expect((await send({ enabled: true, revision: 1 }, "?memberId=other")).status).toBe(422);
  const local = { ...context, workspaceId: crypto.randomUUID(), workbench: { source: "local" as const, name: "开发" } };
  const root = "https://workspace.test/api/v1/workbench/resources";
  const detail = async (target: typeof context | typeof local) =>
    (await handle(new Request(`${root}/items/${id}?versionId=${resource.version.id}`), target)).json();
  expect(await detail(local)).toMatchObject({ resource: { preference: { enabled: true, revision: 0 } } });
  expect(await detail(context)).toMatchObject({ resource: { preference: { enabled: false, revision: 1 } } });
  expect((await send({ enabled: true, revision: 1, workspaceId: local.workspaceId })).status).toBe(422);
  expect((await handle(new Request(root + "/catalog?workspaceId=" + local.workspaceId), context)).status).toBe(422);
  valid = false;
  expect((await send({ enabled: true, revision: 1 })).status).toBe(403);
  expect((await preferences.list(cloud)).get(id)?.enabled).toBe(false);
  valid = true; granted = false;
  expect((await send({ enabled: true, revision: 1 })).status).toBe(404);
  granted = true;
  resource.version.id = crypto.randomUUID();
  expect(await detail(context)).toMatchObject({ resource: { preference: { enabled: false, revision: 1 } } });
});

test.skipIf(!database)("a member-only credential cannot read a manifest and workspace choices filter only direct resources", async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const f = await enterpriseFixture(isolated.db);
  const preferences = createDshResourcePreferences({ db: isolated.db });
  const targets = (["cloud", "local", "local"] as const).map(workspaceSource =>
    ({ ...f.scope, workspaceSource, workspaceId: crypto.randomUUID() }));
  const rows = ["skill", "mcp", "knowledge", "extension"].map(key => ({
    resource: { id: crypto.randomUUID(), name: key, key },
    version: { id: crypto.randomUUID(), number: 1, definition: {} },
  }));
  const source = (index: number) => ({ current: async () => [rows[index]!] });
  const viewer = createDshResourceViewer({ identity: f.identity, preferences,
    models: { workspaceCatalog: async () => [], personalUsage: async () => { throw new Error("unused"); } },
    skills: { current: async () => [], previewVersion: async () => { throw new Error("unused"); } },
    mcp: source(1), agents: { roster: async () => [] },
  });
  const actor = (await f.identity.actor(new Headers({ Cookie: await f.signInMember() })))!;
  const app = createApp(createDshIntegration({
    access: async request => targets.find(t => "Bearer " + t.workspaceId === request.headers.get("Authorization")) ?? null,
    models: { current: async () => [] }, agents: { roster: async () => [] }, preferences,
    skills: source(0), mcp: source(1), knowledge: source(2), extensionResources: source(3),
  }));
  const read = (bearer: string) => f.request(app, "/api/v1/runtime/manifest?workspaceId=" + targets[0]!.workspaceId,
    { bearer, headers: { "X-Mothership-Extension-Resources": "1" } });
  expect((await read(f.scope.memberId)).status).toBe(403);
  for (const target of targets) {
    const before = (await (await read(target.workspaceId)).json()).data;
    expect(before.directSkillIds).toEqual([rows[0]!.version.id]);
    expect(before.mcp).toHaveLength(3);
    const context = { actor, scope: f.scope, workspaceId: target.workspaceId,
      workbench: { source: target.workspaceSource, name: "工作台" }, verify: async () => true };
    const root = "https://workspace.test/api/v1/workbench/resources";
    const catalog = async () => (await (await viewer(new Request(root + "/catalog"), context)).json()).resources[0].preference;
    expect(await catalog()).toEqual({ enabled: true, revision: 0 });
    const response = await viewer(new Request(root + "/items/" + rows[1]!.resource.id + "/preference", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false, revision: 0 }),
    }), context);
    expect(response.status).toBe(200);
    expect(await catalog()).toEqual({ enabled: false, revision: 1 });
    for (const row of rows) {
      if (row !== rows[1]) await preferences.set(target, row.resource.id, false, 0, async () => true);
    }
    expect((await (await read(target.workspaceId)).json()).data).toMatchObject({ directSkillIds: [], mcp: [] });
  }
});
