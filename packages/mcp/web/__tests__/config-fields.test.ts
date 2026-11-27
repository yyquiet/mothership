import { expect, test } from "bun:test";
import { reconcileFields, type Fields } from "../config-fields";

test("review preserves local changes and the latest ordinary and write-only settings", () => {
  const old: Fields = { name: "Original", key: "3d-tools", description: "Base", url: "https://old.test", auth: "headers", transport: "http",
    headers: [{ name: "Authorization", value: "", existing: true, sensitive: true, configured: true },
      { name: "Tenant", sensitive: false, value: "old", existing: true }] };
  const local: Fields = { ...old, description: "Local edits" };
  const latest: Fields = { ...old, name: "Remote", url: "https://new.test",
    headers: [{ ...old.headers![0]!, configured: false }, { name: "Tenant", value: "", existing: true, sensitive: true, configured: true },
      { name: "Region", value: "east", sensitive: false, existing: true }] };
  expect(reconcileFields(old, local, latest)).toMatchObject({ name: "Remote", description: "Local edits", url: "https://new.test", headers: latest.headers });
  local.headers = [{ ...old.headers![0]!, remove: true }, { ...old.headers![1]!, value: "replacement" }];
  expect(reconcileFields(old, local, latest).headers).toEqual([{ ...latest.headers![0]!, remove: true },
    { ...latest.headers![1]!, value: "replacement" }, latest.headers![2]!]);
});

test("review keeps a new private argument group private unless explicitly edited", () => {
  const old: Fields = { key: "sdk", name: "Sdk", description: "", transport: "stdio", args: "public", argsSensitive: false };
  const latest = { ...old, args: undefined, argsSensitive: true };
  expect(reconcileFields(old, { ...old, description: "new" }, latest)).toMatchObject({ args: undefined, argsSensitive: true });
  expect(reconcileFields(old, { ...old, args: "new argument" }, latest)).toMatchObject({ args: "new argument", argsSensitive: true });
});

test("a local private replacement stays write-only when another editor made the field public", () => {
  const old: Fields = { key: "sdk", name: "Sdk", description: "", transport: "stdio", argsSensitive: true,
    env: [{ name: "MODE", value: "", sensitive: true, configured: true, existing: true }] };
  const latest = { ...old, args: "server public", argsSensitive: false, env: [{ name: "MODE", value: "public", sensitive: false, existing: true }] };
  const local = { ...old, args: "private replacement", env: [{ ...old.env![0]!, value: "private replacement" }] };
  expect(reconcileFields(old, local, latest)).toMatchObject({ argsSensitive: true, env: [{ sensitive: true }] });
});

test("switching transports on the server cannot leave stale write-only presence indicators", () => {
  const old: Fields = { key: "sdk", name: "Sdk", description: "", transport: "http", auth: "headers",
    headers: [{ name: "Authorization", value: "", sensitive: true, configured: true, existing: true }] };
  const merged = reconcileFields(old, { ...old, url: "https://local.test" }, { ...old, name: "New server name", transport: "stdio", command: "uvx", headers: undefined });
  expect(merged.name).toBe("New server name");
  expect(merged.headers?.[0]?.configured).toBeFalsy();
});
