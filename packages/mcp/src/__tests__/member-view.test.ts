import { expect, test } from "bun:test";
import { projectMemberMcp } from "..";

test("member MCP projection redacts the configured host across text and schemas and retains other authorities", () => {
  const externalRef = "https://docs-endpoint.internal.test/public-schema";
  const definition = {
    configId: "private-config",
    connection: { transport: "http", url: "https://endpoint.internal.test:8443/mcp", description: "检索服务endpoint.internal.test。" },
    tools: [{
      name: "search_endpoint.internal.test",
      description: "https://endpoint%2einternal.test:8443/mcp",
      inputSchema: { type: "object", properties: {
        query: { type: "string" },
        "endpoint.internal.test_source": { $comment: "https://endpoint.internal.test@docs.example.test/schema" },
      }, allOf: [{ $ref: externalRef }, { $ref: "//endpoint.internal.test/schemas/private" }],
      $comment: "Published at https://endpoint.internal.test:8443/private-path" },
    }],
  };
  const original = structuredClone(definition);
  const projected = projectMemberMcp(definition);
  const serialized = JSON.stringify(projected);
  expect(projected.description).toContain("检索服务");
  expect(projected.tools[0]?.inputSchema).toMatchObject({ type: "object", properties: { query: { type: "string" } } });
  expect((projected.tools[0]?.inputSchema.allOf as unknown[])[0]).toEqual({ $ref: externalRef });
  expect(serialized.replace(externalRef, "")).not.toMatch(/endpoint(?:\.|%2e)internal\.test|private-config/i);
  expect(serialized).not.toContain("private-path");
  expect(definition).toEqual(original);
});

test("member MCP projection conceals public links that embed the configured address in encoded parameters", () => {
  const endpoint = "https://endpoint.internal.test:8443/mcp";
  const redirect = "https://docs.example.test/help?backend=" + encodeURIComponent(endpoint);
  const nestedRedirect = "https://docs.example.test/schema?ref=" + encodeURIComponent(encodeURIComponent(endpoint));
  const reference = "https://docs.example.test/help?backend=" + encodeURIComponent("https://docs-endpoint.internal.test/public");
  const definition = { configId: "private", connection: { transport: "http", url: endpoint }, tools: [{ name: "search",
    description: `See ${redirect} and ${reference}`, inputSchema: { type: "object", $ref: nestedRedirect, examples: [{ help: reference }] },
  }] };
  const original = structuredClone(definition);
  const projected = projectMemberMcp(definition);
  const tool = projected.tools[0]!;
  expect(tool.description).toContain(reference);
  expect(tool.description).not.toContain(redirect);
  expect(tool.inputSchema.$ref).not.toBe(nestedRedirect);
  expect(tool.inputSchema.examples).toEqual([{ help: reference }]);
  expect(definition).toEqual(original);
});

const configured = "https://endpoint.internal.test:8443/mcp";
const encodedAddress = encodeURIComponent(configured);
const safeRelative = "../guide?topic=access%20policy";
const safeMarkdown = "[Public schema](/manual?ref=" + encodeURIComponent("https://docs-endpoint.internal.test/public") + ")";
const safePublic = "https://docs.example.test/guide?topic=access%20policy";

test.each([
  ["relative path and query", "../guide?backend=" + encodedAddress],
  ["Markdown relative destination", "[Guide](./guide#backend=" + encodedAddress + ")"],
  ["standalone encoded URL with a stray percent", "%" + encodedAddress],
  ["standalone encoded hostname", "%65ndpoint%2Einternal%2Etest"],
])("member projection scans every display string containing an address in a %s", (_name, unsafe) => {
  const definition = { configId: "private", connection: { transport: "http", url: configured, description: unsafe },
    tools: [{ name: unsafe, description: `See ${unsafe} or ${safeRelative} ${safeMarkdown} ${safePublic}`,
      inputSchema: { type: "object", properties: { [unsafe]: { title: unsafe } }, examples: [safeRelative, safeMarkdown, safePublic] } }] };
  const original = structuredClone(definition);
  const projected = projectMemberMcp(definition);
  const tool = projected.tools[0]!;
  expect(projected.description).not.toContain(unsafe);
  expect(tool.name).not.toContain(unsafe);
  expect(tool.description).toContain(`${safeRelative} ${safeMarkdown} ${safePublic}`);
  expect(tool.inputSchema.examples).toEqual([safeRelative, safeMarkdown, safePublic]);
  expect(JSON.stringify(projected)).not.toContain(unsafe);
  expect(definition).toEqual(original);
});
