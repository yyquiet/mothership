import { createScheduler } from "@mothership/scheduler";
import { createConsoleExtensions } from "@mothership/console-extensions";
import { createExtensionResourcesModule } from "@mothership/extension-resources";
import { checkErrorCodes } from "@mothership/api/contracts";
import { businessReasons } from "./error-catalog";
import { expect, test } from "bun:test";
import { createAgentsModule } from "@mothership/agents";
import { createDshIntegration } from "@mothership/dsh-integration";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createIdentityModule } from "@mothership/identity";
import { createKnowledgeModule, createKnowledgeNativeGateway } from "@mothership/knowledge";
import { createMcpModule } from "@mothership/mcp";
import { createModelsModule } from "@mothership/models";
import { createPluginsModule, exportRoutes, defaultArchiveLimits } from "@mothership/plugins";
import { createCluster, createSandboxesModule } from "@mothership/sandboxes";
import { createSkillsModule } from "@mothership/skills";
import { createWorkbenchesModule } from "@mothership/workbenches";
import { contractIssue, classify, nativeProtocol } from "@mothership/api/server";
import { dshWorkbenchAppearancePath, dshResourceViewerPath, dshWorkbenchConnectionPath, dshWorkbenchRestartPath,
  dshWorkbenchUpdatePath, isWorkbenchApiPath } from "@mothership/dsh-integration/contracts";
import { pluginBrowserPath, appExportBrowserPath } from "@mothership/plugins/contracts";
import { createApp } from "../app";
import { createWorkbench } from "../workbench/gateway";
import { openDatabase } from "../db/database";

/** Print a machine-readable inventory from the same routes exercised by CI. */
function report(method: string, path: string) {
  if (process.env.MOTHERSHIP_API_INVENTORY !== "1") return;
  const browser = isWorkbenchApiPath(path);
  const protocol = classify(path, method);
  const caller = browser ? "DSH browser" : path.startsWith("/api/v1/runtime/") ? "DSH runtime"
    : path.startsWith("/api/v1/local-workbenches/") ? "launcher" : path.startsWith("/api/open/") ? "third party"
    : protocol === "native" ? "protocol client" : "console";
  const reason = nativeProtocol(path) ?? (protocol === "stream" ? "extension SSE" : protocol === "binary" ? "file bytes" : protocol === "mixed" ? "preview or download" : undefined);
  console.log(JSON.stringify({ origin: browser ? "workbench" : "console", method, path, caller, protocol, reason }));
}

test("independent gateway and device upgrades use component paths", () => {
  for (const [method, path] of [
    ["GET", dshWorkbenchAppearancePath], ["POST", dshResourceViewerPath + "/items/:id/run"],
    ["GET", appExportBrowserPath], ["POST", appExportBrowserPath], ["GET", appExportBrowserPath + "/:id"],
    ["POST", appExportBrowserPath + "/:id/cancel"],
    ["GET", dshWorkbenchConnectionPath], ["POST", dshWorkbenchRestartPath],
    ["GET", dshWorkbenchUpdatePath], ["POST", dshWorkbenchUpdatePath],
    ...["catalog", "usage", "account", "items/:id", "items/:id/file"].map(p => ["GET", dshResourceViewerPath + "/" + p] as const),
    ["PATCH", dshResourceViewerPath + "/items/:id/preference"],
    ...["catalog", "installed", "catalog/:id/versions", "catalog/:id/versions/:versionId", "author-targets",
      "submission-target", "upload-intents/:id", "submissions", "submissions/:id"].map(p => ["GET", pluginBrowserPath + "/" + p] as const),
    ...["upload-intents", "upload-intents/:id/abandon", "submissions/:id/withdraw"].map(p => ["POST", pluginBrowserPath + "/" + p] as const),
  ] as const) {
    expect(isWorkbenchApiPath(path)).toBe(true);
    expect(contractIssue(method, path)).toBeUndefined();
    expect(classify(path, method)).toBe("json");
    report(method, path);
  }
  const download = appExportBrowserPath + "/:id/download";
  expect(contractIssue("GET", download)).toBeUndefined();
  expect(classify(download, "GET")).toBe("binary");
  report("GET", download);
  for (const path of ["/downloads/cloud-dsh/v1/bundles/:sha256", "/downloads/local-workbench/releases/:releaseId/:file",
    ...["bootstrap.sh", "bootstrap.ps1", "release.json", "manage.cmd", "manage.sh", "manage.mjs"].map(file => "/downloads/local-workbench/v1/" + file)]) {
    expect(nativeProtocol(path)).toBe("release artifacts and bootstrap scripts");
    report("GET", path);
  }
  for (const path of ["/api/v1/local-workbenches/control", "/api/v1/local-workbenches/data/:id"]) {
    expect(nativeProtocol(path)).toBe("device WebSocket upgrade");
    report("GET", path);
  }
});

test("assembled feature routes have a documented transport and version", async () => {
  // Assembly is lazy. Checking the public surface needs neither a DB connection nor credentials.
  const { client, db } = openDatabase("postgres://localhost:1/unused");
  const secret = "api-inventory-test-only-local-secret";
  const baseURL = "http://localhost";
  const identity = createIdentityModule({ db, baseURL, secret });
  const access = async () => null;
  const deps = { db, identity, access };
  const extensions = createConsoleExtensions({ db, identity, secret, origin: baseURL, objectStore: null });
  const types = createExtensionResourcesModule({ ...deps, registry: extensions.registry, authorizeAgent: async () => false });
  const models = createModelsModule({ ...deps, gateway: null, management: {
    secret, directory: identity.directory, runtimeReference: () => null, runtimeScope: access,
  } });
  const skills = createSkillsModule(deps);
  const mcp = createMcpModule({ ...deps, secret });
  const knowledge = createKnowledgeModule({ ...deps, config: null });
  const native = createKnowledgeNativeGateway({ identity, consoleOrigin: baseURL, serviceKey: secret });
  const agents = createAgentsModule({ ...deps, skills, mcp, knowledge });
  const manifest = createDshIntegration({ access, models, skills, mcp, knowledge, agents });
  const plugins = createPluginsModule({ db, identity, compatibility: pluginCompatibility, objectStore: null,
    verifyUploadProof: async () => false, resolveRuntime: access });
  const exports = exportRoutes({ service: plugins.appExports, limits: defaultArchiveLimits,
    resolveRuntime: access, consoleContext: async () => null, browserScope: async () => null,
    brand: async () => ({ brand: {}, brandFallback: false }) });
  const local = createWorkbenchesModule({ db, identity, platformOrigin: baseURL });
  const cluster = { url: new URL(baseURL), key: secret };
  const sandboxes = createSandboxesModule({ db, identity, image: "test", persistent: false, cluster: createCluster({
    ...cluster, poolId: "default", cpu: 1, memoryMb: 512, diskGb: 1, relaySecret: secret,
  }) });
  const gateway = createWorkbench({ platformOrigin: new URL(baseURL), identity, cluster, workspaces: sandboxes.service,
    domain: "test.local", port: 0, secure: false, relaySecret: secret });
  try {
    const scheduler = createScheduler({ db, identity, origin: baseURL, enabled: true });
    const app = createApp(scheduler.plugin, extensions.plugin, types.plugin, identity.plugin, models.plugin, skills.plugin, mcp.plugin, agents.plugin,
      knowledge.plugin, native, manifest, plugins.plugin, exports.plugin, local.plugin, sandboxes.plugin, gateway.plugin);
    const spec = await (await app.handle(new Request(baseURL + "/openapi/json"))).json();
    const seen = new Set<string>();
    for (const { method, path } of app.routes) {
      const key = method + " " + path;
      expect(contractIssue(method, path), key).toBeUndefined();
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
      report(method, path);
      const protocol = classify(path, method);
      if (protocol === "native") continue;
      const operation = spec.paths[path.replace(/:([^/]+)/g, "{$1}")]?.[method.toLowerCase()];
      expect(operation?.responses?.[400]?.content["application/json"].schema.required, key).toContain("error");
      if (protocol === "binary") continue;
      const success = operation.responses[200] ?? operation.responses[201];
      if (protocol === "stream") expect(success.content["text/event-stream"].schema.type, key).toBe("string");
      else expect(success.content["application/json"].schema.required, key).toContain("data");
    }
    // Organizations can read authorized models. Only the platform gateway owns writes.
    expect(seen).toContain("POST /api/model-gateway/models");
    expect(seen).toContain("POST /api/v1/runtime/models/:id/chat/completions");
    expect([...seen].filter(key => key.includes("/organizations/:organizationId/models")).sort()).toEqual([
      "GET /api/organizations/:organizationId/models",
      "GET /api/organizations/:organizationId/models/catalog",
    ]);
    expect(seen).toContain("GET /api/v1/runtime/manifest");
    expect(seen).toContain("GET /api/console-extensions/theme");
    expect(seen).toContain("GET /api/console-extensions/:id/theme-impact");
    expect([...seen].filter(key => key.startsWith("GET /api/console-extensions/") && key.endsWith("/events"))).toEqual([
      "GET /api/console-extensions/:id/events",
    ]);
    expect(seen).toContain("PUT /api/v1/extensions/:id/files/:ticket");
    expect(seen).toContain("GET /api/v1/extensions/:id/files/:ticket");
    expect(seen).toContain("GET /api/v1/runtime/extension-resources/:id/files/:ticket");
    expect(seen).toContain("GET /api/app-exports/:id/download");
    expect(seen).toContain("POST /api/v1/runtime/app-exports/claims");
    expect(seen).toContain("PUT /api/v1/runtime/app-exports/:id/uploads/:part");
    expect(seen).toContain("POST /api/v1/runtime/app-exports/:id/complete");
    expect(seen).toContain("POST /api/v1/local-workbenches/challenges");
    expect(seen).toContain("GET /api/organizations/:organizationId/workbenches/:id/local-handoffs/:operationId");
    expect(seen).toContain("DELETE /api/organizations/:organizationId/workbenches/:id/local-handoffs/:operationId");
    expect(seen).toContain("GET /api/organizations/:organizationId/workbenches/:id/dsh-update");
    expect(seen).toContain("POST /api/organizations/:organizationId/workbenches/:id/dsh-update");
    expect(seen).toContain("GET /api/workspace-resources/pools");
    expect(seen).toContain("GET /api/workspace-resources/recovery-candidates");
    expect(seen).toContain("POST /api/workspace-resources/workspaces/:id/start");
    expect(seen).toContain("GET /api/workspace-resources/workspaces/:id/readiness");
    expect(seen).not.toContain("GET /api/sandbox-resources/recovery-candidates");
    expect(seen).toContain("GET /api/sandbox-resources/pools");
    expect(seen).toContain("PATCH /api/knowledge/:id/enabled");
  } finally {
    local.close();
    await mcp.close();
    await knowledge.close();
    await client.end();
  }
});

test.each(["/users", "/api/Bad_Name", "/api/runtime/manifest", "/api/local-workbenches/v1/control",
  "/api/open/users", "/api/v1/users", "/api/v1/runtime/BadPath", "/unregistered-protocol"])(
  "rejects unclassified or misplaced endpoint %s", path => expect(contractIssue("GET", path)).toBeTruthy(),
);

test("public error codes have one owner, including after wire normalization", () => {
  expect(() => checkErrorCodes(businessReasons)).not.toThrow();
  expect(() => checkErrorCodes({ one: ["invalid-tag"], two: ["INVALID_TAG"] })).toThrow("INVALID_TAG");
  expect(() => checkErrorCodes({ other: ["not_found"] })).toThrow("NOT_FOUND");
  expect(() => checkErrorCodes({ other: ["bad code"] })).toThrow("bad code");
});
