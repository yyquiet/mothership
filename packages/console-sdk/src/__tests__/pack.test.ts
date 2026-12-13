import { expect, test } from "bun:test";
import { zipSync } from "fflate";
import { pack, unpack } from "../index";

const manifest = { format: 1, key: "brand", version: "1.0.0", sdk: "^1", appearance: { name: "ACME" } };
test("canonical, data-only archives reject other files and incompatible contracts", () => {
  const bytes = pack(manifest);
  expect(unpack(bytes).manifest.key).toBe("brand");
  expect(() => pack({ ...manifest, sdk: "^2" })).toThrow("SDK");
  expect(() => pack({ ...manifest, requires: ["missing"] })).toThrow("missing");
  expect(() => unpack(zipSync({ "../server.mjs": bytes }))).toThrow();
  bytes[50] ^= 1;
  expect(() => unpack(bytes)).toThrow();
});

test("single-file bundles must export the correct entrypoints without external runtimes", () => {
  const page = { ...manifest, pages: [{ key: "settings", title: "Sample" }] };
  expect(() => pack(page, undefined, "export function mount(){}")).toThrow("register");
  expect(() => pack(page, undefined, 'import React from "react"; export function register(){return React}')).toThrow("独立模块");
  expect(() => pack(page, undefined, 'export function register(){ return import("https://example.invalid/x") }')).toThrow("独立模块");
  expect(() => pack({ ...page, pages: [...page.pages, ...page.pages] }, undefined, "export function register(){}")).toThrow("重复");
});
