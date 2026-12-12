import { afterAll, expect, test } from "bun:test";
import { createDshResourcePreferences, createDshResourceViewer } from "@mothership/dsh-integration";
import type { DshResourceCatalog } from "@mothership/dsh-integration/contracts";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("resource preferences persist, isolate members, reject stale writes and roll back denied transactions", async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const f = await enterpriseFixture(isolated.db);
  const create = createDshResourcePreferences;
  const preferences = create({ db: isolated.db });
  const resourceId = crypto.randomUUID();
  const verify = async () => true;
  expect((await preferences.list(f.scope)).get(resourceId)).toBeUndefined();
  expect(await preferences.set(f.scope, resourceId, false, 0, verify)).toEqual({ enabled: false, revision: 1 });
  expect((await create({ db: isolated.db }).list(f.scope)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
  expect((await preferences.list({ ...f.scope, memberId: crypto.randomUUID() })).size).toBe(0);
  await expect(preferences.set(f.scope, resourceId, true, 0, verify)).rejects.toMatchObject({ status: 409 });
  await expect(preferences.set(f.scope, resourceId, true, 1, async () => false)).rejects.toMatchObject({ status: 403 });
  expect((await preferences.list(f.scope)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
  let checks = 0;
  await expect(preferences.set(f.scope, resourceId, true, 1, async () => ++checks === 1)).rejects.toMatchObject({ status: 403 });
  expect((await preferences.list(f.scope)).get(resourceId)).toEqual({ enabled: false, revision: 1 });
  const concurrent = await Promise.allSettled([
    preferences.set(f.scope, resourceId, true, 1, verify), preferences.set(f.scope, resourceId, false, 1, verify),
  ]);
  expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(concurrent.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
  expect((await preferences.list(f.scope)).get(resourceId)?.revision).toBe(2);
});

test.skipIf(!database)("browser preference writes validate direct grants, payloads and the original live identity", async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const f = await enterpriseFixture(isolated.db);
  const actor = (await f.identity.actor(new Headers({ Cookie: await f.signInMember() })))!;
  const id = crypto.randomUUID(), versionId = crypto.randomUUID(), workspaceId = crypto.randomUUID();
  const resource = { resource: { id, key: "handbook", name: "产品手册" }, version: { id: versionId, number: 1, definition: {} } };
  let granted = true, valid = true;
  const preferences = createDshResourcePreferences({ db: isolated.db });
  const handle = createDshResourceViewer({ identity: f.identity, preferences,
    models: { workspaceCatalog: async () => [], personalUsage: async () => { throw new Error("unused"); } },
    skills: { current: async () => [], previewVersion: async () => { throw new Error("unused"); } },
    mcp: { current: async () => [] }, knowledge: { current: async () => granted ? [resource] : [] }, agents: { roster: async () => [] },
  });
  const context = { actor, scope: f.scope, workspaceId, verify: async () => valid };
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
  valid = false;
  expect((await send({ enabled: true, revision: 1 })).status).toBe(403);
  expect((await preferences.list(f.scope)).get(id)?.enabled).toBe(false);
  valid = true; granted = false;
  expect((await send({ enabled: true, revision: 1 })).status).toBe(404);
});
