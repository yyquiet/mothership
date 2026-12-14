import { expect, test } from "bun:test";
import { deploymentOrigins } from "../internal-http";

const platform = "http://100.64.0.10:5173";
const internal = { MOTHERSHIP_URL: platform, MOTHERSHIP_INTERNAL_HTTP: "true" };
const deployment = (origins: string, extra: Record<string, string> = {}) =>
  deploymentOrigins({ ...internal, MOTHERSHIP_INTERNAL_HTTP_ORIGINS: origins, ...extra });

test("non-local HTTP needs explicit matching rules and the switch, with an exact port by default", () => {
  expect(deployment(platform).platformOrigin.origin).toBe(platform);
  for (const origins of ["", "http://100.64.0.10", "http://100.64.0.10:5174", "http://100.64.0.11:*"])
    expect(() => deployment(origins)).toThrow("MOTHERSHIP_URL");
  expect(() => deployment("*", { MOTHERSHIP_INTERNAL_HTTP: "false" })).toThrow("MOTHERSHIP_URL");
  expect(() => deploymentOrigins(internal)).toThrow("MOTHERSHIP_URL");
  expect(deployment("http://100.64.0.10:*").platformOrigin.origin).toBe(platform);
  expect(deployment("http://[fd00::1]:*", { MOTHERSHIP_URL: "http://[fd00::1]:81" }).platformOrigin.port).toBe("81");
});

test("workbench scheme follows the console and HTTP must cover all one-label workspace hosts", () => {
  const wb = { WORKBENCH_DOMAIN: "wb.internal", WORKBENCH_PUBLIC_PORT: "3001" };
  expect(deployment(platform + ", http://*.wb.internal:3001", wb).workbench).toEqual({ domain: "wb.internal", port: 3001, secure: false });
  for (const rule of ["http://wb.internal:*", "http://*.other.internal:*", "http://*.wb.internal:3002", "http://id.wb.internal:3001"])
    expect(() => deployment(platform + "," + rule, wb)).toThrow("WORKBENCH_DOMAIN");
  expect(deployment("*", { ...wb, MOTHERSHIP_URL: "https://console.internal" }).workbench?.secure).toBe(true);
  expect(deploymentOrigins({ MOTHERSHIP_URL: "http://localhost", WORKBENCH_DOMAIN: "localhost" }).workbench?.secure).toBe(false);
  expect(() => deployment("*", { ...wb, WORKBENCH_PUBLIC_PORT: "65536" })).toThrow("WORKBENCH_PUBLIC_PORT");
});

test("host wildcards match one label and a fixed suffix, never a bare domain or another suffix", () => {
  const check = (host: string) => deployment("http://*.example.internal:*", { MOTHERSHIP_URL: "http://" + host });
  expect(check("Console.Example.internal:3000").platformOrigin.hostname).toBe("console.example.internal");
  for (const host of ["example.internal", "badexample.internal", "a.b.example.internal", "a.example.internal.evil"])
    expect(() => check(host)).toThrow("MOTHERSHIP_URL");
});

test("legacy runtime HTTP requires the switch, an explicit list scopes both runtime origins", () => {
  const runtime = { MOTHERSHIP_URL: "https://console.example", MOTHERSHIP_RESOURCE_ORIGIN: "http://host.docker.internal:3000",
    MOTHERSHIP_DSH_RELEASE_ORIGIN: "http://archive.internal" };
  expect(deploymentOrigins({ ...internal, ...runtime }).resourceOrigin?.port).toBe("3000");
  expect(() => deploymentOrigins(runtime)).toThrow("MOTHERSHIP_RESOURCE_ORIGIN");
  expect(() => deployment("", runtime)).toThrow("MOTHERSHIP_RESOURCE_ORIGIN");
  expect(() => deployment(runtime.MOTHERSHIP_RESOURCE_ORIGIN, runtime)).toThrow("MOTHERSHIP_DSH_RELEASE_ORIGIN");
  expect(deployment("http://host.docker.internal:*,http://archive.internal:80", runtime).releaseOrigin?.origin).toBe(runtime.MOTHERSHIP_DSH_RELEASE_ORIGIN);
});

test("malformed rules and malformed targets fail before URL normalization even in wildcard mode", () => {
  for (const value of ["https://host", "http://host/path", "http://user@host", "http://*.100.64.0.10:*", "http://100.64.*.*",
    "http://*", "http://foo.*.internal", "http://host:0", "http://host:99999", "http://host?", "http://host#",
    "http://10.0.0.0/8", "http://*.com:*", "http://host,", "*,http://host"])
    expect(() => deployment(value)).toThrow("MOTHERSHIP_INTERNAL_HTTP_ORIGINS");
  for (const target of ["http://@host", "http://host?", "http://host#", "http://host/path/..", "http://host\\", "ftp://host",
    "http://*.example.com", "http://host:0", "http://host\n", "http://user:secret@host"])
    expect(() => deployment("*", { MOTHERSHIP_URL: target })).toThrow("MOTHERSHIP_URL");
});

test("the default policy keeps HTTPS and local browser development without opening the rest of the network", () => {
  for (const url of ["https://console.example.com", "http://localhost:8080", "http://127.0.0.1", "http://[::1]", "http://team.local"])
    expect(deploymentOrigins({ MOTHERSHIP_URL: url }).platformOrigin.origin).toBe(url);
  for (const url of ["http://team.local.test", "http://127.0.0.2", "http://192.168.1.1", "http://100.64.0.10"])
    expect(() => deploymentOrigins({ MOTHERSHIP_URL: url })).toThrow("MOTHERSHIP_URL");
  expect(() => deployment("http://100.64.0.10/:*")).toThrow("MOTHERSHIP_INTERNAL_HTTP_ORIGINS");
});
