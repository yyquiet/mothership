import { syncAuthorization } from "@mothership/authorization";
import { createCloudDshRelease, createDshIntegration, createDshResourcePreferences, createDshResourceViewer } from "@mothership/dsh-integration";
import { createAgentsModule } from "@mothership/agents";
import { createMcpModule } from "@mothership/mcp";
import { createSkillsModule } from "@mothership/skills";
import { createModelsModule } from "@mothership/models";
import { createKnowledgeModule, createKnowledgeNativeGateway } from "@mothership/knowledge";
import { createS3ObjectStore } from "@mothership/oss";
import { createPluginsModule, readDeploymentLimits, type PluginUploadProof } from "@mothership/plugins";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createWorkbenchesModule, planLocalMemberWorkbenches, planLocalStop, releaseRoutes } from "@mothership/workbenches";
import { localPluginRuntime } from "./workbench/local-runtime";
import { pluginRuntimeAccess } from "./workbench/plugin-runtime";
import { createWorkbench } from "./workbench/gateway";
import { credentialInstance, planMemberWorkspaces, createCluster, createSandboxesModule, createToolSandboxRuntime } from "@mothership/sandboxes";
import type { SystemPublicationContext } from "@mothership/publications";
import type { ResourceReference, ResourceDependencyImpact, ResourceImpactProposal } from "@mothership/publications/contracts";
import { knowledgeConfig, knowledgeOidcConfig, modelGatewayConfig, runtimeOrigin, sandboxConfig, storageConfig, systemResourceConfig } from "./config";
import { createIdentityModule } from "@mothership/identity";
import { createApp } from "./app";
import { openDatabase } from "./db/database";
import { finishAppShutdown } from "./shutdown";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535");
const { DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL } = process.env;
if (!DATABASE_URL || !BETTER_AUTH_SECRET || !MOTHERSHIP_URL) {
  throw new Error("DATABASE_URL, BETTER_AUTH_SECRET, and MOTHERSHIP_URL are required");
}
const storage = storageConfig();
const { db, client } = openDatabase(DATABASE_URL);
const knowledgeSettings = knowledgeConfig();
const knowledgeOidc = knowledgeOidcConfig(process.env, knowledgeSettings);
const platformOrigin = new URL(MOTHERSHIP_URL);
const domain = process.env.WORKBENCH_DOMAIN;
const webPort = Number(process.env.WORKBENCH_PORT ?? "3001");
if (domain && !/^[a-z0-9]+(?:[.\-][a-z0-9]+)*$/i.test(domain)) throw new Error("Invalid WORKBENCH_DOMAIN");
const workbenchHttp = process.env.WORKBENCH_HTTP === "true";
const releaseDir = process.env.MOTHERSHIP_LOCAL_WORKBENCH_RELEASE_DIR;
if (releaseDir && (!domain || platformOrigin.protocol !== (workbenchHttp ? "http:" : "https:") ||
    platformOrigin.href !== platformOrigin.origin + "/")) {
  throw new Error("Local workbenches require WORKBENCH_DOMAIN and a bare MOTHERSHIP_URL origin matching WORKBENCH_HTTP");
}
const releases = releaseDir ? await releaseRoutes(releaseDir, platformOrigin.origin) : null;
let local: ReturnType<typeof createWorkbenchesModule> | null = null;
let workbench: ReturnType<typeof createWorkbench> | null = null;
await syncAuthorization(db);
const identity = createIdentityModule({ db, secret: BETTER_AUTH_SECRET, baseURL: MOTHERSHIP_URL, oidc: knowledgeOidc,
  async memberLifecycle(tx, org, member, action) {
    await planMemberWorkspaces(tx, org, member, action);
    return local ? local.planStop(tx, org, member, action !== "stop") : planLocalMemberWorkbenches(tx, org, member, action);
  },
  async organizationLifecycle(tx, org) {
    if (local) return local.planStop(tx, org);
    await planLocalStop(tx, org, undefined, false);
  },
});
const settings = sandboxConfig();
const resources = systemResourceConfig();
const resourceOrigin = runtimeOrigin();
const cloudReleaseDir = process.env.MOTHERSHIP_DSH_RELEASE_DIR ??
  (process.env.NODE_ENV === "production" ? "/app/releases/cloud-dsh/current" : undefined);
const cloudRelease = settings && domain && cloudReleaseDir ? await createCloudDshRelease(cloudReleaseDir) : undefined;
const cloudReleaseOrigin = cloudRelease ? runtimeOrigin("MOTHERSHIP_DSH_RELEASE_ORIGIN") ?? resourceOrigin : undefined;
if (cloudRelease && !cloudReleaseOrigin) {
  throw new Error("Cloud DSH releases require MOTHERSHIP_DSH_RELEASE_ORIGIN or MOTHERSHIP_RESOURCE_ORIGIN reachable from cloud workbenches");
}
const sandboxes = settings ? createSandboxesModule({ db, identity, ...settings, cluster: createCluster({
  ...settings, relaySecret: BETTER_AUTH_SECRET, resourceOrigin, consoleOrigin: platformOrigin,
  cloudRelease: cloudRelease && cloudReleaseOrigin ? { origin: cloudReleaseOrigin, descriptor: cloudRelease.descriptor } : undefined,
}) }) : null;
if (releases) local = createWorkbenchesModule({
  db, identity, platformOrigin: platformOrigin.origin,
  cloud: sandboxes ? {
    async get(actor, org) {
      const workspace = await sandboxes.service.mine(actor, org);
      if (!workspace) return null;
      const view = await sandboxes.service.view(workspace);
      if (!view.member) return null;
      return { ...view, updatedAt: view.updatedAt.toISOString(), expiresAt: view.expiresAt?.toISOString() ?? null,
        member: { ...view.member, removedAt: view.member.removedAt?.toISOString() ?? null } };
    },
    connect: (request, org, id, returnTo) => {
      if (!workbench) return Promise.resolve(Response.json({ error: "工作台入口未配置", code: "UNAVAILABLE" }, { status: 503 }));
      const headers = new Headers(request.headers);
      headers.delete("Content-Length");
      headers.set("Content-Type", "application/json");
      return workbench.plugin.handle(new Request(new URL(`/api/organizations/${org}/sandboxes/${id}/connect`, platformOrigin), {
        method: "POST", headers, body: JSON.stringify({ returnTo }),
      }));
    },
  } : undefined,
  connectLocal: (request, binding, returnTo) => workbench!.connectLocal(request, binding, returnTo),
});
const runtimeReference = (request: Request) => local?.runtime.reference(request)
  ?? credentialInstance(BETTER_AUTH_SECRET, request.headers.get("Authorization"));
const runtimeScope = async (reference: string) => reference.startsWith("local:")
  ? local?.runtime.scope(reference) ?? null : sandboxes?.service.runtimeScope(reference) ?? null;
const access = async (request: Request) => {
  const reference = runtimeReference(request);
  return reference && (reference.startsWith("local:") || resourceOrigin) ? runtimeScope(reference) : null;
};
const models = createModelsModule({ db, identity, access, gateway: modelGatewayConfig(), management: {
  secret: BETTER_AUTH_SECRET, directory: identity.directory, runtimeReference, runtimeScope,
} });
type PublicationContext = SystemPublicationContext<unknown>;
/** Delegates reference reads to both owners on the caller's connection. */
async function dependencyReferences(actor: PublicationContext["actor"], ids: readonly string[], connection?: PublicationContext["connection"]): Promise<ResourceReference[]> {
  const [agentRefs, pluginRefs] = await Promise.all([
    agents.dependencyReferences(actor, ids, connection), plugins.dependencyReferences(actor, ids, connection),
  ]);
  return [...agentRefs, ...pluginRefs];
}
/** Combines previews without changing either domain's fixed-reference or grant semantics. */
async function dependencyImpact(actor: PublicationContext["actor"], kind: "skill" | "mcp" | "knowledge", ids: readonly string[],
  proposal: ResourceImpactProposal, connection?: PublicationContext["connection"]): Promise<ResourceDependencyImpact[]> {
  const [agentImpact, pluginImpact] = await Promise.all([
    agents.dependencyImpact(actor, kind, ids, proposal, connection), plugins.dependencyImpact(actor, kind, ids, proposal, connection),
  ]);
  return [...agentImpact, ...pluginImpact];
}
const skills = createSkillsModule({ db, identity, access, artifactRoot: resources.artifactRoot,
  allowRuntimeVersion: (scope, versionId): Promise<boolean> => agents.canUseSkillVersion(scope, versionId),
  dependencyImpact: (actor, ids, proposal, connection) => dependencyImpact(actor, "skill", ids, proposal, connection),
  dependencyReferences,
});
const toolRuntime = settings ? createToolSandboxRuntime({ url: settings.url, key: settings.key, poolId: settings.toolPoolId }) : undefined;
const mcp = createMcpModule({ db, identity, access, secret: BETTER_AUTH_SECRET, runnerImage: resources.mcpRunnerImage,
  toolRuntime: toolRuntime && { ...toolRuntime, async launch(input) {
    await sandboxes!.initialize();
    return toolRuntime.launch(input);
  } },
  authorizeAgent: (scope, agentVersionId, mcpVersionId): Promise<boolean> => agents.canUseMcp(scope, agentVersionId, mcpVersionId),
  dependencyImpact,
  dependencyReferences,
});
const knowledge = createKnowledgeModule({ db, identity, access, config: knowledgeSettings, consoleOrigin: new URL(MOTHERSHIP_URL).origin,
  authorizeAgent: (scope, agentVersionId, versionId): Promise<boolean> => agents.canUseKnowledge(scope, agentVersionId, versionId),
  dependencyReferences,
  dependencyImpact,
  ...(knowledgeOidc && knowledgeSettings ? { nativeLaunch: async (_actor, binding) => ({
    url: new URL(binding ? "/mothership/knowledge/" + encodeURIComponent(binding.knowledgeBaseId) : "/api/v1/auth/oidc/start", knowledgeSettings.frontendURL).href,
  }) } : {}),
});
const agents = createAgentsModule({ db, identity, skills, mcp, knowledge,
  dependencyImpact: (actor, ids, proposal): Promise<ResourceDependencyImpact[]> => plugins.dependencyImpact(actor, "agent", ids, proposal),
  dependencyReferences: (actor, ids): Promise<ResourceReference[]> => plugins.dependencyReferences(actor, ids),
});
const knowledgeNative = knowledgeSettings ? createKnowledgeNativeGateway({ identity, serviceKey: knowledgeSettings.key,
  consoleOrigin: new URL(MOTHERSHIP_URL).origin, nativeOrigin: knowledgeSettings.frontendURL.origin, oidcEnabled: !!knowledgeOidc }) : null;
const resourcePreferences = createDshResourcePreferences({ db });
const integration = createDshIntegration({ access, models, skills, mcp, knowledge, agents, preferences: resourcePreferences });
const resourceViewer = createDshResourceViewer({ identity, models, skills, mcp, knowledge, agents, preferences: resourcePreferences });
const objectStore = storage ? createS3ObjectStore(storage) : null;
const plugins = createPluginsModule({
  db, objectStore, limits: readDeploymentLimits(process.env), compatibility: pluginCompatibility, identity,
  sources: { skill: skills, mcp, agent: { publishedVersion: agents.publishedVersion, publishedForGrant: agents.publishedForGrant, visible: agents.policyVisible },
    knowledge: { publishedVersion: knowledge.publishedVersion, visible: knowledge.policyVisible, grantScope: knowledge.grantScope } },
  verifyUploadProof: async (binding: PluginUploadProof, connection): Promise<boolean> => workbench?.verifyPluginProof(binding, connection) ?? false,
  currentReportInstance: async (instanceId, workspaceId) =>
    (await local?.catalog.resolveOrigin(instanceId))?.workspaceId === workspaceId ||
    (await sandboxes?.service.runtimeIdentity(instanceId))?.workspaceId === workspaceId,
  ...localPluginRuntime(local, pluginRuntimeAccess(BETTER_AUTH_SECRET, resourceOrigin && sandboxes ? sandboxes.service : null, identity)),
});
workbench = domain && (local || sandboxes && settings) ? createWorkbench({
  identity, workspaces: sandboxes?.service, cluster: settings ?? undefined, domain,
  local: local ?? undefined, localPlatformOrigin: local ? platformOrigin : undefined,
  port: Number(process.env.WORKBENCH_PUBLIC_PORT ?? 0), secure: !workbenchHttp,
  relaySecret: BETTER_AUTH_SECRET,
  cloudRelease: cloudRelease && { descriptor: cloudRelease.descriptor, consoleOrigin: platformOrigin.origin },
  viewer: resourceViewer,
  plugins: {
    browser: plugins.browser, actorSession: identity.actorSession,
    lockMemberSession: identity.lockWorkbenchMemberSession, lockTarget: sandboxes?.service.lockWorkbenchTarget ?? (async () => null),
  },
}) : null;
const app = createApp(identity.plugin, plugins.plugin, models.plugin, skills.plugin, mcp.plugin, knowledge.plugin, agents.plugin, integration, ...(sandboxes ? [sandboxes.plugin] : []),
  ...(knowledgeNative ? [knowledgeNative] : []),
  ...(workbench ? [workbench.plugin] : []), ...(cloudRelease ? [cloudRelease.routes] : []),
  ...(local && releases ? [local.plugin, releases] : [])).listen({ hostname: process.env.HOST ?? "127.0.0.1", port,
    maxRequestBodySize: resources.maxRequestBodySize });
console.info("Mothership listening on %s", app.server?.url);
const workbenchServer = workbench?.start({ hostname: process.env.HOST ?? "127.0.0.1", port: webPort });
let after: string | undefined;
let reconciliation: Promise<void> | undefined;
const worker = sandboxes ? setInterval(() => {
  if (reconciliation) return;
  reconciliation = sandboxes.initialize().then(() => sandboxes.service.reconcileSuspensions(after)).then((result) => {
    after = result.after;
    if (result.failed) console.warn("Workspace suspension reconciliation will retry %d cases", result.failed);
  }, () => console.warn("Workspace suspension reconciliation unavailable")).finally(() => { reconciliation = undefined; });
}, 10_000) : undefined;
worker?.unref();
let localReconciliation: Promise<void> | undefined;
const localWorker = local ? setInterval(() => {
  if (localReconciliation) return;
  localReconciliation = local!.sweep().catch(() => console.warn("Local workbench reconciliation will retry"))
    .finally(() => { localReconciliation = undefined; });
}, 5000) : undefined;
localWorker?.unref();
let modelReconciliation: Promise<void> | undefined;
const modelWorker = setInterval(() => {
  if (modelReconciliation) return;
  modelReconciliation = models.reconcile().catch(() => console.warn("Model gateway credential reconciliation will retry"))
    .finally(() => { modelReconciliation = undefined; });
}, 10_000);
modelWorker.unref();
let mcpReconciliation: Promise<void> | undefined;
const mcpWorker = setInterval(() => {
  if (mcpReconciliation) return;
  mcpReconciliation = mcp.reconcile().catch(() => console.warn("MCP sandbox reconciliation will retry"))
    .finally(() => { mcpReconciliation = undefined; });
}, 10_000);
mcpWorker.unref();
let knowledgeReconciliation: Promise<void> | undefined;
const knowledgeWorker = knowledgeSettings ? setInterval(() => {
  if (knowledgeReconciliation) return;
  knowledgeReconciliation = knowledge.reconcile().catch(() => console.warn("Knowledge document reconciliation will retry"))
    .finally(() => { knowledgeReconciliation = undefined; });
}, 10_000) : undefined;
knowledgeWorker?.unref();
// Retry orphan collection after crashes and failed file removals, using the publication lock.
let skillReconciliation: Promise<void> | undefined;
const skillWorker = setInterval(() => {
  if (skillReconciliation) return;
  skillReconciliation = skills.reconcile().catch(() => console.warn("Skill artifact collection will retry"))
    .finally(() => { skillReconciliation = undefined; });
}, 60_000);
skillWorker.unref();
let pluginReconciliation: Promise<void> | undefined;
const pluginWorker = objectStore ? setInterval(() => {
  if (pluginReconciliation) return;
  pluginReconciliation = plugins.reconcile().catch(() => console.warn({ stage: "reconcile", errorCode: "unavailable" }))
    .finally(() => { pluginReconciliation = undefined; });
}, 60_000) : undefined;
pluginWorker?.unref();
const stop = async () => {
  if (worker) clearInterval(worker);
  if (localWorker) clearInterval(localWorker);
  local?.close();
  clearInterval(modelWorker);
  clearInterval(mcpWorker);
  clearInterval(skillWorker);
  if (pluginWorker) clearInterval(pluginWorker);
  if (knowledgeWorker) clearInterval(knowledgeWorker);
  await finishAppShutdown([
    // Closing MCP ends SSE streams that the HTTP server otherwise waits for during shutdown.
    () => mcp.close(),
    () => knowledge.close(),
    () => app.stop(),
    () => workbenchServer?.stop(),
    () => reconciliation,
    () => localReconciliation,
    () => modelReconciliation,
    () => mcpReconciliation,
    () => skillReconciliation,
    () => pluginReconciliation,
    () => knowledgeReconciliation,
  ], () => objectStore?.close(), () => client.end());
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
