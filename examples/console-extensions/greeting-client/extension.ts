import { defineExtension } from "@mothership/console-sdk";
import { formatContract } from "../greeting/extension";

export default defineExtension({
  key: "greeting-client", name: "问候语调用方", version: "1.0.1",
  entry: { server: "server.ts" },
  services: { consumes: { greeting: { ...formatContract, version: "^1.0.0" } } },
  features: { preview: { name: "预览问候语", requires: ["services.greeting"] } },
  contributes: { operations: [{ key: "preview", feature: "preview", method: "POST", access: "authenticated", ...formatContract.methods.render }] },
});
