import { can, syncAuthorization } from "@mothership/authorization";
import {
  createCloudDshRelease,
  createDshIntegration,
  createDshResourcePreferences,
  createDshResourceViewer,
} from "@mothership/dsh-integration";
import { createAgentsModule } from "@mothership/agents";
import { createMcpModule } from "@mothership/mcp";
import { createSkillsModule } from "@mothership/skills";
import { createModelsModule } from "@mothership/models";
import { createKnowledgeModule, createKnowledgeNativeGateway } from "@mothership/knowledge";
import { projectStandaloneBrand, standaloneDescriptor, verifyStandaloneArchive } from "@mothership/dsh-integration/standalone";
import { exportAccess } from "./workbench/export-access";
import { createPluginsModule, exportRoutes, readDeploymentLimits, type PluginUploadProof } from "@mothership/plugins";
import { createWorkbenchesModule, planLocalStop, releaseRoutes, type WorkspaceDeleted } from "@mothership/workbenches";
import { manifestAccess } from "./workbench/manifest-access";
import { localPluginRuntime } from "./workbench/local-runtime";
import { pluginRuntimeAccess } from "./workbench/plugin-runtime";
import { createWorkbench } from "./workbench/gateway";
import { redisSessionStore } from "./workbench/session-store";
import {
  credentialInstance,
  relayKey,
  planMemberWorkspaces,
  createCluster,
  createSandboxesModule,
  createToolSandboxRuntime,
} from "@mothership/sandboxes";
import type { SystemPublicationContext } from "@mothership/publications";
import type { ResourceReference, ResourceDependencyImpact, ResourceImpactProposal } from "@mothership/publications/contracts";
import {
  deploymentConfig,
  modelGatewayConfig,
  cloudRuntimeDirectory,
  sandboxConfig,
  systemResourceConfig,
} from "./config";
import { createIdentityModule } from "@mothership/identity";

import { createScheduler } from "@mothership/scheduler";
import { createConsoleExtensions, modelInstallations, recordModelChange } from "@mothership/console-extensions";
import { createExtensionResourcesModule } from "@mothership/extension-resources";
import { ConfigurationError } from "./operator-errors";
import type { ObjectStore } from "@mothership/oss";
import type { openDatabase } from "./db/database";
import type { businessHost } from "./business-host";

/** Built-in plugins retain typed business interfaces and share the caller's transactions. */
export async function assembleBusiness(
  host: ReturnType<typeof businessHost>,
  db: ReturnType<typeof openDatabase>["db"],
  objectStore: ObjectStore | null,
  BETTER_AUTH_SECRET: string,
  MOTHERSHIP_URL: string,
  restart?: () => void,
) {
  const { platformOrigin, workbench: workbenchConfig, redisUrl, resourceOrigin, releaseOrigin, knowledgeSettings, knowledgeOidc } =
    deploymentConfig({ ...process.env, MOTHERSHIP_URL });
  const webPort = Number(process.env.WORKBENCH_PORT ?? "3001");
  const releaseDir = process.env.MOTHERSHIP_LOCAL_WORKBENCH_RELEASE_DIR;
  if (releaseDir && !workbenchConfig) throw new Error("Local workbenches require WORKBENCH_DOMAIN");
  const releases = releaseDir ? await releaseRoutes(releaseDir, platformOrigin.origin) : null;
  const { pluginCompatibility, pluginCatalogDigest } = await import("@mothership/dsh-integration/plugin-compatibility").catch(() => {
    throw new ConfigurationError("CONFIG_DSH_TARGET_MISMATCH");
  });
  const expectedDsh = pluginCompatibility.dshVersion;
  if ((process.env.DSH_VERSION && process.env.DSH_VERSION !== expectedDsh) ||
      (releases && releases.dshVersion !== expectedDsh) ||
      (releases?.catalogDigest && releases.catalogDigest !== pluginCatalogDigest())) throw new ConfigurationError("CONFIG_DSH_TARGET_MISMATCH");
  // Reject mixed releases before synchronizing permissions or mounting business plugins.
  const settings = sandboxConfig();
  const cloudReleaseDir = settings && cloudRuntimeDirectory(settings.persistent);
  const cloudRelease = cloudReleaseDir ? await createCloudDshRelease(cloudReleaseDir, {
    key: id => relayKey(BETTER_AUTH_SECRET, id),
    // The first download can race the return of the Cluster create request.
    active: async (id): Promise<boolean> => Boolean(await sandboxes?.service.runtimeScope(id)),
  }) : undefined;
  if (cloudRelease && cloudRelease.descriptor.dshVersion !== expectedDsh)
    throw new ConfigurationError("CONFIG_DSH_TARGET_MISMATCH");
  const cloudReleaseOrigin = cloudRelease ? (releaseOrigin ?? resourceOrigin) : undefined;
  if (cloudRelease && !cloudReleaseOrigin) {
    throw new Error(
      "Cloud DSH releases require MOTHERSHIP_DSH_RELEASE_ORIGIN or MOTHERSHIP_RESOURCE_ORIGIN reachable from cloud workbenches",
    );
  }
  let local: ReturnType<typeof createWorkbenchesModule> | null = null;
  let workbench: ReturnType<typeof createWorkbench> | null = null;
  const preferences = createDshResourcePreferences({ db });
  const clearLocalPreferences: WorkspaceDeleted = (tx, target) =>
    preferences.clear(tx, { ...target, workspaceSource: "local" });
  await syncAuthorization(db);
  const identity = await host.install(
    "identity",
    [],
    () =>
      createIdentityModule({
        db,
        secret: BETTER_AUTH_SECRET,
        baseURL: platformOrigin.origin,
        oidc: knowledgeOidc,
        async memberLifecycle(tx, org, member, action) {
          await planMemberWorkspaces(tx, org, member, action);
          if (local) return local.planStop(tx, org, member, action !== "stop");
          await planLocalStop(tx, org, member, action !== "stop", clearLocalPreferences);
        },
        async organizationLifecycle(tx, org) {
          if (local) return local.planStop(tx, org);
          await planLocalStop(tx, org, undefined, false);
        },
      }),
    (value, life) => {
      life.mount(value.core);
    },
  );
  await host.install(
    "organization-management",
    ["identity"],
    () => identity.administration,
    (routes, life) => life.mount(routes),
  );
  const resources = systemResourceConfig();
  const sandboxes = await host.install(
    "cloud",
    ["identity"],
    () =>
      settings
        ? createSandboxesModule({
            db,
            identity,
            ...settings,
            onWorkspaceDeleted: (tx, target) => preferences.clear(tx, { ...target, workspaceSource: "cloud" }),
            runtimeAvailable: Boolean(cloudRelease),
            cluster: createCluster({
              ...settings,
              relaySecret: BETTER_AUTH_SECRET,
              resourceOrigin,
              consoleOrigin: platformOrigin,
              cloudRelease:
                cloudRelease && cloudReleaseOrigin ? { origin: cloudReleaseOrigin, descriptor: cloudRelease.descriptor } : undefined,
            }),
          })
        : null,
    (value, life) => {
      if (!value) return;
      life.mount(value.plugin);
      let after: string | undefined;
      life.every(10_000, async () => {
        await value.initialize();
        const result = await value.service.reconcileSuspensions(after);
        after = result.after;
        if (result.failed) console.warn("Workspace suspension reconciliation will retry %d cases", result.failed);
      });
    },
  );
  if (releases)
    local = await host.install(
      "local",
      ["identity", "cloud"],
      () =>
        createWorkbenchesModule({
          onWorkspaceDeleted: clearLocalPreferences,
          db,
          identity,
          platformOrigin: platformOrigin.origin,
          cloud: sandboxes
            ? {
                async get(actor, org) {
                  const workspace = await sandboxes.service.mine(actor, org);
                  if (!workspace) return null;
                  const view = await sandboxes.service.view(workspace);
                  if (!view.member) return null;
                  return {
                    ...view,
                    updatedAt: view.updatedAt.toISOString(),
                    expiresAt: view.expiresAt?.toISOString() ?? null,
                    member: { ...view.member, removedAt: view.member.removedAt?.toISOString() ?? null },
                  };
                },
                connect: (request, org, id, returnTo) => {
                  if (!workbench)
                    return Promise.resolve(Response.json({ error: "工作台入口未配置", code: "UNAVAILABLE" }, { status: 503 }));
                  const headers = new Headers(request.headers);
                  headers.delete("Content-Length");
                  headers.set("Content-Type", "application/json");
                  return workbench.plugin.handle(
                    new Request(new URL(`/api/organizations/${org}/sandboxes/${id}/connect`, platformOrigin), {
                      method: "POST",
                      headers,
                      body: JSON.stringify({ returnTo }),
                    }),
                  );
                },
              }
            : undefined,
          launcherRelease: releases.launcher,
          runtimeRelease: releases.runtime,
          updateLocal: (request, binding, anchor) => workbench!.updateLocal(request, binding, anchor),
          connectLocal: (...args) => workbench!.connectLocal(...args),
          localHandoff: (...args) => workbench!.localHandoff(...args),
        }),
      (value, life) => {
        life.mount(value.plugin, releases.plugin);
        life.close(() => value.close());
        life.every(5000, () => value.sweep());
      },
    );
  const runtimeReference = (request: Request) =>
    local?.runtime.reference(request) ?? credentialInstance(BETTER_AUTH_SECRET, request.headers.get("Authorization"));
  const runtimeScope = async (reference: string) =>
    reference.startsWith("local:") ? (local?.runtime.scope(reference) ?? null) : (sandboxes?.service.runtimeScope(reference) ?? null);
  const access = async (request: Request) => {
    const reference = runtimeReference(request);
    return reference && (reference.startsWith("local:") || resourceOrigin) ? runtimeScope(reference) : null;
  };
  const models = await host.install(
    "models",
    ["identity"],
    () =>
      createModelsModule({
        db,
        identity,
        access,
        gateway: modelGatewayConfig(),
        management: {
          secret: BETTER_AUTH_SECRET,
          directory: identity.directory,
          extensions: (tx, ids) => modelInstallations(tx ?? db, ids),
          extensionAudit: recordModelChange,
          runtimeReference,
          runtimeScope,
        },
      }),
    (value, life) => {
      life.mount(value.plugin);
      life.every(10_000, () => value.reconcile());
    },
  );
  type PublicationContext = SystemPublicationContext<unknown>;
  /** Delegates reference reads to both owners on the caller's connection. */
  async function dependencyReferences(
    actor: PublicationContext["actor"],
    ids: readonly string[],
    connection?: PublicationContext["connection"],
  ): Promise<ResourceReference[]> {
    const [agentRefs, pluginRefs] = await Promise.all([
      agents.dependencyReferences(actor, ids, connection),
      plugins.dependencyReferences(actor, ids, connection),
    ]);
    return [...agentRefs, ...pluginRefs];
  }
  /** Combines previews without changing either domain's fixed-reference or grant semantics. */
  async function dependencyImpact(
    actor: PublicationContext["actor"],
    kind: "skill" | "mcp" | "knowledge",
    ids: readonly string[],
    proposal: ResourceImpactProposal,
    connection?: PublicationContext["connection"],
  ): Promise<ResourceDependencyImpact[]> {
    const [agentImpact, pluginImpact] = await Promise.all([
      agents.dependencyImpact(actor, kind, ids, proposal, connection),
      plugins.dependencyImpact(actor, kind, ids, proposal, connection),
    ]);
    return [...agentImpact, ...pluginImpact];
  }
  const skills = await host.install(
    "skills",
    ["identity"],
    () =>
      createSkillsModule({
        db,
        identity,
        access,
        artifactRoot: resources.artifactRoot,
        allowRuntimeVersion: (scope, versionId): Promise<boolean> => agents.canUseSkillVersion(scope, versionId),
        dependencyImpact: (actor, ids, proposal, connection) => dependencyImpact(actor, "skill", ids, proposal, connection),
        dependencyReferences,
      }),
    (value, life) => {
      life.mount(value.plugin);
      life.every(60_000, () => value.reconcile());
    },
  );
  const toolRuntime = settings
    ? createToolSandboxRuntime({ url: settings.url, key: settings.key, poolId: settings.toolPoolId })
    : undefined;
  const mcp = await host.install(
    "mcp",
    ["identity", "cloud"],
    () =>
      createMcpModule({
        db,
        identity,
        access,
        secret: BETTER_AUTH_SECRET,
        runnerImage: resources.mcpRunnerImage,
        toolRuntime: toolRuntime && {
          ...toolRuntime,
          async launch(input) {
            await sandboxes!.initialize();
            return toolRuntime.launch(input);
          },
        },
        authorizeAgent: (scope, agentVersionId, mcpVersionId): Promise<boolean> =>
          agents.canUseMcp(scope, agentVersionId, mcpVersionId),
        dependencyImpact,
        dependencyReferences,
      }),
    (value, life) => {
      life.mount(value.plugin);
      life.close(() => value.close());
      life.every(10_000, () => value.reconcile());
    },
  );
  const knowledge = await host.install(
    "knowledge",
    ["identity"],
    () =>
      createKnowledgeModule({
        db,
        identity,
        access,
        config: knowledgeSettings,
        consoleOrigin: platformOrigin.origin,
        authorizeAgent: (scope, agentVersionId, versionId): Promise<boolean> =>
          agents.canUseKnowledge(scope, agentVersionId, versionId),
        dependencyReferences,
        dependencyImpact,
        ...(knowledgeOidc && knowledgeSettings
          ? {
              nativeLaunch: async (_actor, binding) => ({
                url: new URL(
                  binding ? "/mothership/knowledge/" + encodeURIComponent(binding.knowledgeBaseId) : "/api/v1/auth/oidc/start",
                  knowledgeSettings.frontendURL,
                ).href,
              }),
            }
          : {}),
      }),
    (value, life) => {
      life.mount(value.plugin);
      life.close(() => value.close());
      if (knowledgeSettings) life.every(10_000, () => value.reconcile());
    },
  );
  const schedulerFlag = process.env.MOTHERSHIP_SCHEDULER_ENABLED ?? "true";
  if (!["true", "false"].includes(schedulerFlag)) throw Error("MOTHERSHIP_SCHEDULER_ENABLED 必须为 true 或 false");
  const enabled = schedulerFlag === "true";
  const scheduler = createScheduler({ db, identity, origin: platformOrigin.origin, enabled });
  const extensions: ReturnType<typeof createConsoleExtensions> = await host.install(
    "console-extensions",
    ["identity", "models"],
    () =>
      createConsoleExtensions({
        services: host.services(),
        db,
        identity,
        models: models.extensions,
        scheduleEnabled: scheduler.extensionEnabled,
        secret: BETTER_AUTH_SECRET,
        origin: platformOrigin.origin,
        objectStore,
        safe: process.env.MOTHERSHIP_EXTENSIONS_SAFE_MODE === "true",
        restart,
        builtins: () => {
          const modules = host.modules();
          if (!modules.has("local")) modules.set("local", false);
          return Array.from(modules, ([key, configured]) => ({
            key, configured, conditional: ["local", "cloud", "knowledge-native", "scheduler"].includes(key),
          }));
        },
        protocols: (id, connection) => extensionResources.protocols(id, connection),
        impact: (actor, id) => extensionResources.impact(actor, id),
      }),
    async (value, life) => {
      life.close(value.close);
      await value.start();
      life.mount(value.plugin);
    },
  );
  // 后装配、先关闭：扩展处理器退出后才能释放其 Cordis 上下文。
  await host.install("scheduler", ["identity", "console-extensions"], () => enabled ? scheduler : null, async (value, life) => {
    life.mount(scheduler.plugin);
    if (!value) return;
    life.close(value.close);
    await value.start(await extensions.schedules());
    life.every(1000, value.tick);
    life.every(3_600_000, value.clean);
  });
  const extensionResources: ReturnType<typeof createExtensionResourcesModule> = await host.install(
    "extension-resources",
    ["console-extensions"],
    () =>
      createExtensionResourcesModule({
        db,
        identity,
        access,
        runtimeReference,
        registry: extensions.registry,
        dependencyReferences: (actor, ids, connection): Promise<ResourceReference[]> =>
          agents.dependencyReferences(actor, ids, connection),
        dependencyImpact: (actor, kind, ids, proposal): Promise<ResourceDependencyImpact[]> =>
          agents.dependencyImpact(actor, kind, ids, proposal),
        authorizeAgent: (scope, agentVersionId, versionId): Promise<boolean> =>
          agents.canUseExtensionResource(scope, agentVersionId, versionId),
      }),
    (value, life) => life.mount(value.plugin),
  );
  const agents = await host.install(
    "agents",
    ["skills", "mcp", "knowledge", "extension-resources"],
    () =>
      createAgentsModule({
        db,
        identity,
        skills,
        mcp,
        knowledge,
        extensionResources,
        dependencyImpact: (actor, ids, proposal): Promise<ResourceDependencyImpact[]> =>
          plugins.dependencyImpact(actor, "agent", ids, proposal),
        dependencyReferences: (actor, ids): Promise<ResourceReference[]> => plugins.dependencyReferences(actor, ids),
      }),
    (value, life) => {
      life.mount(value.plugin);
    },
  );
  await host.install(
    "knowledge-native",
    ["knowledge"],
    () =>
      knowledgeSettings
        ? createKnowledgeNativeGateway({
            identity,
            serviceKey: knowledgeSettings.key,
            consoleOrigin: platformOrigin.origin,
            nativeOrigin: knowledgeSettings.frontendURL.origin,
            oidcEnabled: !!knowledgeOidc,
          })
        : null,
    (value, life) => {
      if (value) life.mount(value);
    },
  );
  const integration = await host.install(
    "dsh",
    ["models", "agents"],
    () => {
      const sources = {
        models,
        skills,
        mcp,
        knowledge,
        agents,
        extensionResources,
        preferences,
      };
      const workspaceAccess = manifestAccess(BETTER_AUTH_SECRET, resourceOrigin ? sandboxes?.service : null, local?.runtime);
      return {
        routes: createDshIntegration({
          access: workspaceAccess, ...sources,
          async canSubmit(scope) {
            const member = await identity.activeMember(scope.organizationId, scope.memberId);
            return !!member && can(member, "plugin.submit");
          },
        }),
        viewer: createDshResourceViewer({ identity, ...sources }),
      };
    },
    (value, life) => {
      life.mount(value.routes);
      if (cloudRelease) life.mount(cloudRelease.routes);
    },
  );
  const accessExports = exportAccess(identity, sandboxes?.service, local?.catalog);
  const pluginRuntime = localPluginRuntime(
    local, pluginRuntimeAccess(BETTER_AUTH_SECRET, resourceOrigin && sandboxes ? sandboxes.service : null, identity),
  );
  const limits = readDeploymentLimits(process.env);
  async function publicBrand() {
    const { brand, fallback } = projectStandaloneBrand(await extensions.appearance());
    return { brand, brandFallback: fallback };
  }
  const plugins = await host.install(
    "plugins",
    ["agents", "dsh"],
    () => {
      const module = createPluginsModule({
        db,
        objectStore,
        limits,
        appExports: {
          verifyWorkspace: accessExports.verifyWorkspace,
          descriptor: async () => standaloneDescriptor((await publicBrand()).brand),
          verifyArchive: async args => verifyStandaloneArchive({ ...args, brand: (await publicBrand()).brand }),
        },
        compatibility: pluginCompatibility,
        identity,
        sources: {
          skill: skills,
          mcp,
          agent: {
            publishedVersion: agents.publishedVersion,
            publishedForGrant: agents.publishedForGrant,
            visible: agents.policyVisible,
          },
          knowledge: {
            publishedVersion: knowledge.publishedVersion,
            visible: knowledge.policyVisible,
            grantScope: knowledge.grantScope,
          },
        },
        verifyUploadProof: async (binding: PluginUploadProof, connection): Promise<boolean> =>
          workbench?.verifyPluginProof(binding, connection) ?? false,
        currentReportInstance: async (instanceId, workspaceId) =>
          (await local?.catalog.resolveOrigin(instanceId))?.workspaceId === workspaceId ||
          (await sandboxes?.service.runtimeIdentity(instanceId))?.workspaceId === workspaceId,
        ...pluginRuntime,
      });
      const exports = exportRoutes({ service: module.appExports, resolveRuntime: pluginRuntime.resolveRuntime,
        limits, brand: publicBrand, browserScope: accessExports.browserScope, consoleContext: accessExports.consoleContext });
      return { ...module, exports };
    },
    (value, life) => {
      life.mount(value.plugin, value.exports.plugin);
      const jobs = value.appExports;
      if (objectStore) {
        life.every(60_000, () => value.reconcile());
        if (jobs) life.every(300_000, () => jobs.reconcile());
      }
    },
  );
  workbench =
    workbenchConfig && (local || (sandboxes && settings))
      ? createWorkbench({
          identity,
          workspaces: sandboxes?.service,
          cluster: settings ?? undefined,
          ...workbenchConfig,
          relayStore: redisUrl ? redisSessionStore(redisUrl, BETTER_AUTH_SECRET, identity.workbenchCookie) : undefined,
          local: local ? { ...local, expectedDsh } : undefined,
          platformOrigin,
          relaySecret: BETTER_AUTH_SECRET,
          cloudRelease: cloudRelease && { descriptor: cloudRelease.descriptor, consoleOrigin: platformOrigin.origin },
          viewer: integration.viewer,
          appearance: extensions.appearance,
          plugins: {
            browser: plugins.browser,
            exports: plugins.exports.browser,
            canExport: accessExports.canExport,
            canSubmit: plugins.canSubmit,
            actorSession: identity.actorSession,
            lockMemberSession: identity.lockWorkbenchMemberSession,
            lockTarget: sandboxes?.service.lockWorkbenchTarget ?? (async () => null),
          },
        })
      : null;
  return { workbench, webPort, resources };
}
