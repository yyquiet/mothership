import { defineExtension } from "@mothership/console-sdk";
import { formatContract } from "../greeting/extension";

export default defineExtension({
  key: "greeting-client", name: "问候语调用方", host: "^2", version: "1.0.0",
  entry: { server: "server.ts" },
  services: { consumes: { greeting: { ...formatContract, version: "^1.0.0" } } },
  contributes: { operations: [{ key: "preview", method: "POST", access: "authenticated", ...formatContract.methods.render }] },
});
