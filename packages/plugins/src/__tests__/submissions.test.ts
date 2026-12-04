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
    actor: async () => null,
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
