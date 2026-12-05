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
      activePlatformAdmin: async () => false,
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
    new Request("http://localhost/api/runtime/plugins/uploads/" + crypto.randomUUID(), {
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
  } as unknown as ReturnType<typeof submissionService>, null!, null!);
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
    new Request("http://localhost/_mothership/plugins/submissions/" + id + "/withdraw", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
    { identity, issueProof: () => null, verify: async () => authorized },
  );
  expect(result.status).toBe(401);
  expect(record).toEqual({ revision: 1, status: "pending" });
});
