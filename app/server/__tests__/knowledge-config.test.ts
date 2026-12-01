import { expect, test } from "bun:test";
import { knowledgeConfig, knowledgeOidcConfig } from "../config";

test("knowledge remains an optional service without URLs or credentials", () => {
  expect(knowledgeConfig({})).toBeNull();
  expect(knowledgeConfig({ KNOWLEDGE_PROVIDER: "disabled", WEKNORA_URL: "invalid old setting" })).toBeNull();
  expect(knowledgeOidcConfig({}, null)).toBeUndefined();
});

test("knowledge validates its explicit provider and never accepts embedded credentials or incomplete connections", () => {
  expect(() => knowledgeConfig({ KNOWLEDGE_PROVIDER: "unknown" })).toThrow();
  expect(() => knowledgeConfig({ KNOWLEDGE_PROVIDER: "weknora" })).toThrow();
  const values = { KNOWLEDGE_PROVIDER: "weknora", WEKNORA_URL: "http://localhost:39881", WEKNORA_FRONTEND_URL: "http://localhost:39880", WEKNORA_API_KEY: "private-key" };
  expect(knowledgeConfig(values)).toMatchObject({ instanceId: "weknora", key: "private-key" });
  expect(() => knowledgeConfig({ ...values, WEKNORA_URL: "http://user:password@localhost" })).toThrow();
  expect(() => knowledgeConfig({ ...values, WEKNORA_FRONTEND_URL: "http://localhost/#token" })).toThrow();
});

test("OIDC is optional and binds its only callback to the configured native frontend", () => {
  const config = knowledgeConfig({ KNOWLEDGE_PROVIDER: "weknora", WEKNORA_URL: "http://localhost:39881", WEKNORA_FRONTEND_URL: "http://localhost:39880", WEKNORA_API_KEY: "private-key" })!;
  expect(knowledgeOidcConfig({}, config)).toBeUndefined();
  expect(() => knowledgeOidcConfig({ WEKNORA_OIDC_CLIENT_ID: "native" }, config)).toThrow();
  expect(knowledgeOidcConfig({ WEKNORA_OIDC_CLIENT_ID: "native", WEKNORA_OIDC_CLIENT_SECRET: "test-client-secret" }, config))
    .toEqual({ clientId: "native", clientSecret: "test-client-secret", redirectURI: "http://localhost:39880/api/v1/auth/oidc/callback" });
});

test("the protected native console shares the platform cookie hostname", () => {
  const values = { KNOWLEDGE_PROVIDER: "weknora", WEKNORA_URL: "http://localhost:39980", WEKNORA_FRONTEND_URL: "http://localhost:39980", WEKNORA_API_KEY: "private-key", MOTHERSHIP_URL: "http://localhost:3000" };
  expect(knowledgeConfig(values)?.frontendURL.hostname).toBe("localhost");
  expect(() => knowledgeConfig({ ...values, WEKNORA_FRONTEND_URL: "http://other.localhost:39980" })).toThrow("hostname");
});

test("official knowledge MCP credentials are optional, server-only and configured together", () => {
  const values = { WEKNORA_URL: "http://localhost:39980", WEKNORA_FRONTEND_URL: "http://localhost:39980", WEKNORA_API_KEY: "service-key" };
  expect(knowledgeConfig(values)?.mcp).toBeUndefined();
  expect(() => knowledgeConfig({ ...values, WEKNORA_MCP_ENDPOINT_ID: "endpoint" })).toThrow();
  expect(() => knowledgeConfig({ ...values, WEKNORA_MCP_TOKEN: "private-endpoint-token" })).toThrow();
  const configured = { ...values, WEKNORA_MCP_ENDPOINT_ID: "endpoint", WEKNORA_MCP_TOKEN: "private-endpoint-token" };
  expect(knowledgeConfig(configured)?.mcp).toEqual({ endpointId: "endpoint", token: "private-endpoint-token" });
  expect(() => knowledgeConfig({ ...configured, WEKNORA_MCP_ENDPOINT_ID: "../other" })).toThrow();
  expect(() => knowledgeConfig({ ...configured, WEKNORA_MCP_TOKEN: "secret\r\nheader" })).toThrow();
});
