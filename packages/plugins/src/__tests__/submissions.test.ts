import { browserRoutes } from "../routes/browser";
import type { submissionService } from "../services/submissions";
import { expect, test } from "bun:test";
import * as api from "../index";
import { options } from "./bundle-fixture";

test("module construction defers gateway callbacks and unconfigured storage gives explicit service status", async () => {
  expect(typeof api.createPluginsModule).toBe("function");
  const module = api.createPluginsModule({
    db: null!,
    objectStore: null,
    compatibility: options.compatibility,
    verifyUploadProof: async () => {
      throw Error("unexpected proof verification");
    },
    resolveRuntime: async () => {
      throw Error("unexpected runtime credential check");
    },
    identity: {
      activePlatformPermission: async () => false,
      actor: async () => null,
      activeMember: async () => {
        throw Error("Unexpected member lookup");
      },
      requireOrg: async () => {
        throw Error("Unexpected organization lookup");
      },
    },
  });
  const response = await module.plugin.handle(
    new Request("http://localhost/api/v1/runtime/plugins/uploads/" + crypto.randomUUID(), {
      method: "PUT",
      headers: { authorization: "PluginUpload " + "a".repeat(43) },
      body: "payload",
    }),
  );
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("storage-unavailable");
});

test("a completed withdrawal body requires a fresh browser authorization before mutation", async () => {
  const id = crypto.randomUUID();
  const identity = { userId: "a", organizationId: id, memberId: id, workspaceId: id, instanceId: id };
  const record = { revision: 1, status: "pending" };
  const app = browserRoutes(null!, {
    async withdraw() {
      record.status = "withdrawn";
      record.revision++;
      return record;
    },
  } as unknown as ReturnType<typeof submissionService>, null!, null!, async () => true);
  let authorized = true;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        c.enqueue(new TextEncoder().encode('{"revision":1}'));
        authorized = false;
        c.close();
      },
    },
    { highWaterMark: 0 },
  );
  const result = await app(
    new Request("http://localhost/api/v1/workbench/plugins/submissions/" + id + "/withdraw", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
    { identity, issueProof: () => null, verify: async () => authorized },
  );
  expect(result.status).toBe(401);
  expect(record).toEqual({ revision: 1, status: "pending" });
});

test("author history groups native package identities, prefers published custom names and excludes lost maintenance", async () => {
  const { authorTargets } = await import("../services/author-targets").catch(() => ({} as any));
  expect(typeof authorTargets).toBe("function");
  const record = (packageName: string, status: string, name: string, version: string) => ({
    id: crypto.randomUUID(), packageName, status, name, packageVersion: version, submittedAt: "2026-12-07T00:00:00.000Z", definition: { components: { complete: true, items: [] } },
  });
  const rows = [record("@team/a", "pending", "pending edit", "2.0.0"), record("@team/a", "published", "我的自定义名称", "1.0.0"), record("@team/b", "rejected", "待整改", "1.0.0"), record("@team/other", "published", "旧权限", "1.0.0")];
  const result = await authorTargets(rows as any, async (name: string) => {
    if (name === "@team/other") throw { status: 403 };
    return { resourceId: name === "@team/a" ? "resource-a" : null, highest: name === "@team/a" ? "1.0.0" : null };
  });
  expect(result.map((row: any) => [row.packageName, row.name, row.highest, row.pendingId])).toEqual([
    ["@team/a", "我的自定义名称", "1.0.0", rows[0]!.id], ["@team/b", "待整改", null, null],
  ]);
});

test("history authorization failures cannot be hidden as an empty success", async () => {
  const { authorTargets } = await import("../services/author-targets").catch(() => ({} as any));
  expect(typeof authorTargets).toBe("function");
  await expect(authorTargets([{ packageName: "a", status: "rejected" }] as any, async () => { throw { status: 401 }; })).rejects.toMatchObject({ status: 401 });
});

test("author history uses the actual current publication after an administrator publishes for another maintainer", async () => {
  const { authorTargets } = await import("../services/author-targets");
  const personal = { id: "my-v1", status: "published", packageName: "@team/a", name: "old personal", definition: { packageVersion: "1.0.0" } };
  const current = { name: "管理员更新的名称", definition: { packageVersion: "2.0.0", components: { complete: true, items: [{ id: "new-member" }] } } };
  const rows = await authorTargets([personal] as any, async () => ({resourceId:"resource-a",highest:"2.0.0"}), async () => current as any);
  expect(rows[0]).toMatchObject({name: current.name, highest:"2.0.0",definition:current.definition});
});

test("a stale version or a reused artifact cannot pass the final publication check", async () => {
  const { checkNewVersion } = await import("../services/publication-store");
  const { inspectPluginArchive } = await import("../services/archive");
  const { pluginBundle } = await import("./bundle-fixture");
  const inspected = await inspectPluginArchive(await pluginBundle({}), options);
  const definition = { ...inspected.definition, artifactId: crypto.randomUUID() };
  const prior = [{ definition: { ...definition, packageVersion: "1.2.0" } }];
  for (const [packageVersion, sha256] of [["1.1.0", "a".repeat(64)], ["1.2.0", "b".repeat(64)], ["1.3.0", definition.sha256]] as const) {
    expect(() => checkNewVersion({ ...definition, packageVersion, sha256 }, prior)).toThrow(
      expect.objectContaining({ code: "version-not-new", status: 409 }),
    );
  }
});
