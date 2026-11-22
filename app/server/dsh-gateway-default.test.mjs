import { expect, test } from "bun:test";
import { initializeGatewayDefault } from "../../packages/dsh-integration/image/gateway-default.mjs";

test("a fresh DSH profile defaults to the authorized gateway without overwriting user settings", async () => {
  const stock = { provider: "deepseek-official", model: "deepseek-flash" };
  const gateway = { provider: "enterprise-gateway", model: "chat" };
  const personal = { provider: "personal", model: "personal-chat" };
  const group = ({ provider, model }) => ({ id: provider, models: [{ id: model }] });
  for (const scenario of [
    { candidate: gateway, selected: stock, groups: [group(gateway)], user: {}, change: true },
    { candidate: gateway, selected: stock, groups: [group(gateway), group(stock)], user: {}, change: false },
    { candidate: gateway, selected: stock, groups: [group(gateway)], user: stock, change: false },
    { candidate: gateway, selected: personal, groups: [group(gateway), group(personal)], user: personal, change: false },
    { candidate: null, selected: stock, groups: [], user: {}, change: false },
  ]) {
    const writes = [];
    const rpc = async (method, args) => {
      if (method === "session/modelCatalog") return { default: scenario.selected, groups: scenario.groups };
      if (method === "settings/describe") return { writable: true, namespaces: [{
        ns: "agent-default-model", user: scenario.user, revision: 3,
      }] };
      if (method === "settings/replace") {
        writes.push(args);
        return { value: args.section };
      }
      throw new Error("Unexpected DSH RPC: " + method);
    };
    await initializeGatewayDefault(rpc, scenario.candidate);
    expect(writes).toEqual(scenario.change ? [{ ns: "agent-default-model", section: gateway, expectedRevision: 3 }] : []);
  }
});
