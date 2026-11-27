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
