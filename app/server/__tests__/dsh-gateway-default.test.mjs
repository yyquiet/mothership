import { expect, test } from "bun:test";
import { synchronizeGatewayDefault } from "../../../packages/dsh-integration/image/gateway-default.mjs";

test("sync uses revision-checked native settings to seed or repair the default, leaving personal settings alone", async () => {
  const stock = { provider: "deepseek-official", model: "deepseek-flash" };
  const gateway = { provider: "enterprise-c7dff8f0-b19e-4e5f-a8e3-bf0749a46f88", model: "chat" };
  const replacement = { provider: "enterprise-8f28c947-94a0-4a59-af51-6966caa98aa7", model: "chat-v2" };
  const personal = { provider: "personal", model: "personal-chat" };
  for (const [selected, available, user, candidate, update] of [
    [stock, [gateway], {}, gateway, gateway],
    [stock, [gateway, stock], {}, gateway, null],
    [stock, [gateway], stock, gateway, null],
    [personal, [gateway], personal, gateway, null],
    [gateway, [gateway, replacement], gateway, replacement, null],
    [gateway, [replacement], gateway, replacement, replacement],
    [gateway, [], gateway, undefined, {}],
    [stock, [], {}, undefined, null],
  ]) {
    const writes = [];
    const settings = {
      describe: () => [{ ns: "agent-default-model", value: selected, user, revision: 3 }],
      replace: async (...args) => { writes.push(args); },
    };
    await synchronizeGatewayDefault(settings, selected, available.some((model) => model.provider === selected.provider && model.model === selected.model), candidate);
    expect(writes).toEqual(update ? [["agent-default-model", update, 3]] : []);
  }
});
