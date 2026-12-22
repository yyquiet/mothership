import { defineExtension, sessionContract, z } from "@mothership/console-sdk";

/** 可单独分发给其他实现与消费者，调用点不需要知道安装键。 */
export const formatContract = {
  contract: "greeting.format", version: "1.0.0",
  methods: { render: { input: z.strictObject({ text: z.string().max(256) }), output: z.strictObject({ text: z.string() }) } },
};

export default defineExtension({
  key: "greeting", name: "问候语服务", version: "1.0.0", host: "^2",
  entry: { server: "server.ts" }, contributes: {},
  features: { render: { name: "生成问候语", requires: ["services.session"] } },
  services: {
    consumes: { session: { ...sessionContract, version: "^1" } },
    provides: { formatter: { ...formatContract, access: "authenticated", feature: "render" } },
  },
});
