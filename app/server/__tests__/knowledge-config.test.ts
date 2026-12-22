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
    .toEqual({ clientId: "native", trustedHttpOrigin: "http://localhost:39880", clientSecret: "test-client-secret", redirectURI: "http://localhost:39880/api/v1/auth/oidc/callback" });
});

test("the protected native console shares the platform cookie hostname", () => {
  const values = { KNOWLEDGE_PROVIDER: "weknora", WEKNORA_URL: "http://localhost:39980", WEKNORA_FRONTEND_URL: "http://localhost:39980", WEKNORA_API_KEY: "private-key", MOTHERSHIP_URL: "http://localhost:3000" };
  expect(knowledgeConfig(values)?.frontendURL.hostname).toBe("localhost");
  expect(() => knowledgeConfig({ ...values, WEKNORA_FRONTEND_URL: "http://other.localhost:39980" })).toThrow("WEKNORA_FRONTEND_URL");
  expect(() => knowledgeConfig({ ...values, WEKNORA_FRONTEND_URL: "http://other.local:39980" })).toThrow("hostname");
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

test("internal OIDC pins the configured callback even with a wildcard, rejecting unsafe origins", () => {
  const env = { MOTHERSHIP_URL: "http://100.64.0.10:5173", WEKNORA_FRONTEND_URL: "http://100.64.0.10:39980",
    WEKNORA_URL: "http://gateway:80", WEKNORA_API_KEY: "private-key", WEKNORA_OIDC_CLIENT_ID: "native",
    WEKNORA_OIDC_CLIENT_SECRET: "test-client-secret-for-oidc-netbird", MOTHERSHIP_INTERNAL_HTTP: "true" };
  const read = (extra: Record<string, string>) => {
    const input = { ...env, ...extra };
    return knowledgeOidcConfig(input, knowledgeConfig(input));
  };
  expect(() => read({})).toThrow();
  expect(() => read({ MOTHERSHIP_INTERNAL_HTTP_ORIGINS: env.MOTHERSHIP_URL })).toThrow("WEKNORA_FRONTEND_URL");
  for (const rule of ["*", "http://100.64.0.10:*", env.MOTHERSHIP_URL + "," + env.WEKNORA_FRONTEND_URL]) {
    expect(read({ MOTHERSHIP_INTERNAL_HTTP_ORIGINS: rule })).toMatchObject({
      trustedHttpOrigin: env.WEKNORA_FRONTEND_URL, redirectURI: env.WEKNORA_FRONTEND_URL + "/api/v1/auth/oidc/callback",
    });
  }
  for (const value of ["http://other:39980", "http://@100.64.0.10:39980", env.WEKNORA_FRONTEND_URL + "?",
    env.WEKNORA_FRONTEND_URL + "#", env.WEKNORA_FRONTEND_URL + "/a/..", "https://100.64.0.10:39980"])
    expect(() => read({ MOTHERSHIP_INTERNAL_HTTP_ORIGINS: "*", WEKNORA_FRONTEND_URL: value })).toThrow();
});

test("WeKnora diagnostics distinguish missing credentials, invalid values and the offending MCP field", () => {
  const base = { WEKNORA_URL: "https://api.example.org", WEKNORA_FRONTEND_URL: "https://ui.example.org", WEKNORA_API_KEY: "fixture" };
  const endpoint = { WEKNORA_MCP_ENDPOINT_ID: "valid" };
  const token = { WEKNORA_MCP_TOKEN: "private-test-token" };
  for (const [fields, code, field] of [
    [{ WEKNORA_API_KEY: "" }, "CONFIG_WEKNORA_INCOMPLETE", "WEKNORA_API_KEY"],
    [{ WEKNORA_API_KEY: "private\nkey" }, "CONFIG_WEKNORA_API_KEY_INVALID", "WEKNORA_API_KEY"],
    [{ WEKNORA_API_KEY: "   " }, "CONFIG_WEKNORA_API_KEY_INVALID", "WEKNORA_API_KEY"],
    [endpoint, "CONFIG_WEKNORA_MCP_INCOMPLETE", "WEKNORA_MCP_ENDPOINT_ID and WEKNORA_MCP_TOKEN together"],
    [token, "CONFIG_WEKNORA_MCP_INCOMPLETE", "WEKNORA_MCP_ENDPOINT_ID and WEKNORA_MCP_TOKEN together"],
    [{ ...token, WEKNORA_MCP_ENDPOINT_ID: "../private" }, "CONFIG_WEKNORA_MCP_INVALID", "WEKNORA_MCP_ENDPOINT_ID"],
    [{ ...endpoint, WEKNORA_MCP_TOKEN: "private" }, "CONFIG_WEKNORA_MCP_INVALID", "WEKNORA_MCP_TOKEN"],
  ] as const) {
    const error = (() => { try { knowledgeConfig({ ...base, ...fields }); } catch (cause) { return cause; } })();
    expect(error).toMatchObject({ code, message: expect.stringContaining(field) });
    expect(String(error)).not.toContain("private");
  }
});
