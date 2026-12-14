import { expect, test } from "bun:test";
import { resolve } from "node:path";
import * as config from "../config";

function configure(input: Record<string, string | undefined>) {
  const read = Reflect.get(config, "systemResourceConfig");
  expect(typeof read).toBe("function");
  if (typeof read !== "function") throw new Error("System resource configuration is unavailable");
  return read(input) as { artifactRoot: string; mcpRunnerImage: string; maxRequestBodySize: number };
}

test("system resources use a persistent artifact directory and accept the full upload envelope", () => {
  expect(configure({})).toEqual({
    artifactRoot: resolve("data/skills"),
    mcpRunnerImage: "mothership-mcp-runner:1.0.0",
    maxRequestBodySize: 256 * 1024 * 1024,
  });
  const image = "registry.example/mcp@sha256:" + "a".repeat(64);
  expect(configure({ MOTHERSHIP_SKILL_ARTIFACT_DIR: "./custom-artifacts", MOTHERSHIP_MCP_RUNNER_IMAGE: image }))
    .toMatchObject({ artifactRoot: resolve("custom-artifacts"), mcpRunnerImage: image });
});

test("resource configuration rejects empty paths and invalid image references before starting services", () => {
  for (const path of ["", "\0bad"]) expect(() => configure({ MOTHERSHIP_SKILL_ARTIFACT_DIR: path })).toThrow();
  for (const image of ["", "http://registry/image", "image\nother", " ".repeat(4)])
    expect(() => configure({ MOTHERSHIP_MCP_RUNNER_IMAGE: image })).toThrow();
});

test("verified cloud workspaces require a reachable workbench and a complete deployment release", () => {
  expect(config.cloudRuntimeDirectory(false, {})).toBeUndefined();
  expect(() => config.cloudRuntimeDirectory(true, { WORKBENCH_DOMAIN: "localhost" })).toThrow("build-dsh-release");
  expect(() => config.cloudRuntimeDirectory(true, { MOTHERSHIP_DSH_RELEASE_DIR: "/release" })).toThrow("WORKBENCH_DOMAIN");
  expect(config.cloudRuntimeDirectory(true, { WORKBENCH_DOMAIN: "localhost", NODE_ENV: "production" }))
    .toBe("/app/releases/cloud-dsh/current");
});
