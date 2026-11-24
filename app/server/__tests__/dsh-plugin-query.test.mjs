import { expect, test } from "bun:test";
import { restorePluginQuery } from "../../../packages/dsh-integration/image/plugin-query.mjs";

test("the relay preserves DSH combo URLs through a key/value proxy", () => {
  const combo = "??@deepseek-ai/dsh-client-modules/client.js,another-plugin/client.js&rev=5292e0603b01";
  const direct = new URL("/plugins/" + combo, "http://localhost");
  const proxied = new URL(direct);
  proxied.search = proxied.searchParams.toString();
  restorePluginQuery(direct);
  restorePluginQuery(proxied);
  expect(direct.search).toBe(combo);
  expect(proxied.search).toBe(combo);

  for (const path of [
    "/api/example?%3Ffoo%2Fclient.js=&rev=5292e0603b01",
    "/plugins/?%3Ffoo%2Fclient.js=&rev=5292e0603b01&other=value",
    "/plugins/?%3Ffoo%2Fclient.js%26token%3Dvalue=&rev=5292e0603b01",
  ]) {
    const url = new URL(path, "http://localhost");
    restorePluginQuery(url);
    expect(url.pathname + url.search).toBe(path);
  }
});
