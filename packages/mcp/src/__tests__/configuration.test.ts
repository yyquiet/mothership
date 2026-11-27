import { expect, test } from "bun:test";
import { prepareConfig, summarize } from "../definition";
import { containsSecrets } from "../adapters/streamable-http";

test("explicit ordinary fields are readable while legacy values and authentication fields stay private", () => {
  const legacy = { transport: "http" as const, url: "https://example.test/mcp?tenant=old-hidden", headers: { "X-Old": "old-hidden" } };
  const edited = prepareConfig({ transport: "http", url: "https://example.test/mcp", query: {
    region: { value: "east", sensitive: false }, access_token: { value: "write-only", sensitive: false },
  }, headers: { "X-Mode": { value: "fast", sensitive: false } } }, legacy, "");
  const shown = summarize(edited);
  expect(shown).toMatchObject({ headers: [{ name: "X-Old", sensitive: true, configured: true }, { name: "X-Mode", value: "fast" }],
    query: [{ name: "tenant", sensitive: true }, { name: "region", value: "east" }, { name: "access_token", sensitive: true }] });
  expect(JSON.stringify(shown)).not.toMatch(/old-hidden|write-only/);
  expect(containsSecrets(edited, "fast east")).toBe(false);
  expect(containsSecrets(edited, "echo write-only")).toBe(true);
  expect(() => prepareConfig({ transport: "http", headers: { "x-old": { value: "", sensitive: false } } }, edited, "")).toThrow();
  const replacement = prepareConfig({ transport: "http", headers: { "x-old": { value: "new", sensitive: false } }, query: { tenant: null } }, edited, "");
  expect(JSON.stringify(summarize(replacement))).toContain('"value":"new"');
  expect(JSON.stringify(replacement)).not.toContain("old-hidden");
});

test("stdio arguments require explicit replacement to become ordinary", () => {
  const old = { transport: "stdio" as const, command: "uvx", args: ["hidden"], env: { MODE: "hidden" }, image: "test", environment: "default" as const };
  const edit = { transport: "stdio" as const, environment: "default" as const, command: "uvx", argsSensitive: false };
  expect(() => prepareConfig(edit, old, "test")).toThrow();
  const config = prepareConfig({ ...edit, args: ["--flag", "two words"], env: { MODE: { value: "prod", sensitive: false } } }, old, "test");
  expect(summarize(config)).toMatchObject({ args: ["--flag", "two words"], env: [{ name: "MODE", value: "prod" }] });
  expect(containsSecrets(config, "prod --flag two words")).toBe(false);
});

test("copying historical configuration cannot recover rotated credentials or skipped arguments", async () => {
  const { copyConfig, hasMissingValues } = await import("../definition");
  const source = prepareConfig({ transport: "http", url: "https://example.test/mcp", bearer: "rotated",
    headers: { AuthorizationToken: "obsolete", Locale: { value: "en", sensitive: false } } }, undefined, "");
  const current = prepareConfig({ transport: "http", bearer: "fresh", headers: { AuthorizationToken: null } }, source, "");
  const copy = copyConfig(source, current);
  expect(hasMissingValues(copy)).toBe(true);
  expect(JSON.stringify(copy)).not.toMatch(/rotated|obsolete|fresh/);
  expect(summarize(copy)).toMatchObject({ auth: "bearer", hasBearer: false, headers: [
    { name: "AuthorizationToken", configured: false }, { name: "Locale", value: "en" },
  ] });
});

test("making repeated private URL parameters ordinary replaces every private value", () => {
  const old = { transport: "http" as const, url: "https://example.test/mcp?x=first&x=hidden", headers: {} };
  const edited = prepareConfig({ transport: "http", query: { x: { sensitive: false, value: "first" } } }, old, "");
  expect(JSON.stringify(summarize(edited))).not.toContain("hidden");
});

test("a revoked encrypted row can only seed a candidate from its public settings", async () => {
  const { recoverPublicConfig, hasMissingValues } = await import("../definition");
  const config = recoverPublicConfig({ transport: "http", url: "https://example.test/mcp", hasQuery: true, hasBearer: true,
    headerNames: ["X-Legacy"], auth: "bearer" });
  expect(hasMissingValues(config)).toBe(true);
  expect(summarize(config)).toMatchObject({ hasBearer: false, missingLegacyQuery: true,
    headers: [{ name: "X-Legacy", sensitive: true, configured: false }] });
  const updated = prepareConfig({ transport: "http", bearer: "new-token", headers: { "X-Legacy": "new-header" } }, config, "");
  expect(hasMissingValues(updated)).toBe(true);
  const cleared = prepareConfig({ transport: "http", clearMissingQuery: true }, updated, "");
  expect(hasMissingValues(cleared)).toBe(false);
});

test("switching legacy credential headers to none clears only candidate authentication", () => {
  const old = { transport: "http" as const, url: "https://example.test/mcp",
    headers: { Authorization: "Basic historical", "X-API-Key": "oldkey", "X-Tenant": "east" }, ordinaryHeaders: ["X-Tenant"] };
  expect(summarize(old)).toMatchObject({ auth: "headers" });
  expect(JSON.stringify(summarize(old))).not.toMatch(/historical|oldkey/);
  const candidate = prepareConfig({ transport: "http", auth: "none", headers: {
    Authorization: { value: "", sensitive: true }, "X-API-Key": { value: "", sensitive: true },
  } }, old, "");
  expect(candidate).toMatchObject({ auth: "none", headers: { "X-Tenant": "east" } });
  expect(Object.keys(candidate.transport === "http" ? candidate.headers : {})).toEqual(["X-Tenant"]);
  expect(summarize(candidate)).toMatchObject({ headerNames: ["X-Tenant"], hasBearer: false });
  expect(old.headers.Authorization).toBe("Basic historical");
});

test("older explicit none records cannot resurrect hidden credentials by switching modes", () => {
  const old = { transport: "http" as const, auth: "none" as const, bearer: "oldtoken",
    url: "https://example.test/mcp", headers: { Authorization: "Basic old", Tenant: "east" } };
  const candidate = prepareConfig({ transport: "http", auth: "headers" }, old, "");
  expect(candidate).toMatchObject({ headers: { Tenant: "east" } });
  expect(JSON.stringify(candidate)).not.toContain("Basic old");
  const bearer = prepareConfig({ transport: "http", auth: "bearer" }, old, "");
  expect(summarize(bearer)).toMatchObject({ auth: "bearer", hasBearer: false });
});

test("unclassified HTTP clients can add their first credential header to a legacy endpoint", () => {
  const old = { transport: "http" as const, url: "https://example.test/mcp", headers: { Tenant: "east" } };
  const candidate = prepareConfig({ transport: "http", headers: { Authorization: "Basic new" } }, old, "");
  expect(summarize(candidate)).toMatchObject({ auth: "headers", headers: [
    { name: "Tenant", sensitive: true, configured: true }, { name: "Authorization", sensitive: true, configured: true },
  ] });
});

test("historical public snapshots cannot show or restore known credentials classified as ordinary", async () => {
  const { presentConnection, recoverPublicConfig } = await import("../definition");
  const old = { transport: "http" as const, url: "https://example.test/mcp", hasBearer: false, hasQuery: false,
    headerNames: ["Authorization"], headers: [{ name: "Authorization", sensitive: false as const, value: "old-value" }] };
  expect(presentConnection(old)).toMatchObject({ auth: "headers", headers: [{ name: "Authorization", sensitive: true, configured: true }] });
  expect(JSON.stringify(presentConnection(old))).not.toContain("old-value");
  expect(JSON.stringify(recoverPublicConfig(old))).not.toContain("old-value");
});

test("legacy HTTP saves infer custom auth only from newly supplied credential values", () => {
  const initial = prepareConfig({ transport: "http", url: "https://example.test/mcp" }, undefined, "");
  expect(summarize(initial)).toMatchObject({ auth: "none" });
  const authenticated = prepareConfig({ transport: "http", headers: { Authorization: "Basic new" } }, initial, "");
  expect(authenticated).toMatchObject({ auth: "headers", headers: { Authorization: "Basic new" } });
  const disabled = prepareConfig({ transport: "http", auth: "none", headers: { Authorization: "Basic replaced" } }, authenticated, "");
  expect(disabled).toMatchObject({ auth: "none" });
  expect(summarize(disabled)).toMatchObject({ headerNames: [] });
  for (const value of [null, "", "   "]) {
    const blank = prepareConfig({ transport: "http", headers: { Authorization: value, Tenant: "east" } }, disabled, "");
    expect(summarize(blank)).toMatchObject({ auth: "none", headerNames: ["Tenant"] });
  }
  const bearer = prepareConfig({ transport: "http", bearer: "new-token", headers: { "X-API-Key": "one" } }, initial, "");
  const updated = prepareConfig({ transport: "http", headers: { "X-API-Key": "two" } }, bearer, "");
  expect(updated).toMatchObject({ auth: "bearer", bearer: "new-token", headers: { "X-API-Key": "two" } });
});
