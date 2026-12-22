import { defineExtension, z } from "@mothership/console-sdk";

export default defineExtension({
  key: "acme-langfuse", name: "平台观测", version: "1.0.0", host: "^2", author: "Mothership examples",
  entry: { server: "server.mjs", web: "web.mjs" },
  config: {
    project: { title: "项目", type: "string", required: true },
    secretKey: { title: "密钥", type: "secret" },
  },
  locales: { "en-US": { name: "Observability", "slots.observability": "Observability", "config.project": "Project", "config.secretKey": "Secret key" } },
  contributes: {
    operations: [
      { key: "status", method: "GET", output: z.strictObject({ project: z.string(), configured: z.boolean(), revision: z.int() }) },
      { key: "settings", method: "PUT", input: z.strictObject({ project: z.string().min(1), secretKey: z.string(), revision: z.int().min(0) }),
        output: z.strictObject({ revision: z.int() }) },
    ],
    pages: [{ key: "settings", title: "Langfuse" }],
    slots: [{ at: "knowledge.detail.tabs", key: "observability", title: "观测" }],
  },
});
