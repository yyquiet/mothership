import { defineExtension, z } from "@mothership/console-sdk";

/** 提供方与调用方共享方法契约。 */
export const formatContract = {
  contract: "greeting.format",
  methods: { render: { input: z.strictObject({ text: z.string().max(256) }), output: z.strictObject({ text: z.string() }) } },
};

export default defineExtension({
  key: "greeting", name: "问候语服务", version: "1.0.2",
  entry: { server: "server.ts" }, contributes: {},
  services: {
    provides: { formatter: { ...formatContract, access: "authenticated" } },
  },
});
