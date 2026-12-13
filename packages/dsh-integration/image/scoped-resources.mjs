import * as McpClient from "@deepseek-ai/dsh-mcp-client";
import { FileSystemSkillProvider } from "@deepseek-ai/dsh-skill-filesystem";
import { createScope, scopeOf } from "@deepseek-ai/dsh-scope";
import { createRuntimeCredential } from "./runtime-credential.mjs";

export const name = "mothership-agent-resources";
export const inject = ["skills", "tools"];

// The Loader can serialize preset declarations to the browser. Store the runtime
// plan here and keep both credentials and installed paths out of the declaration.
const hostResources = new WeakMap();
const nativeMcp = { ...McpClient, reusable: true };

/** Mounts a filesystem provider that discovers only the supplied version directories. */
export function mountScopedSkills(ctx, parents) {
  if (parents.length === 0) return async () => {};
  let provider;
  const unregister = ctx.skills.registerProvider((control) => {
    provider = new FileSystemSkillProvider(ctx, control, {
      providerName: "mothership", includeDefaultRoots: false, customSkillDirs: parents, watch: false,
    });
    return provider;
  });
  return async () => { unregister(); await provider.dispose(); };
}

/** Attaches the native client to one preset's tool, resource and instruction registries. */
export async function mountScopedMcp(ctx, versionId, agentVersionId, kind = "mcp") {
  const credentials = createRuntimeCredential();
  const { token } = await credentials.read();
  const { origin } = credentials;
  const path = kind === "extensionResource" ? "extension-resources" : kind === "knowledge" ? "knowledge" : "mcp";
  const handle = ctx.plugin(nativeMcp, {
    serverName: "ent_" + versionId.replaceAll("-", "").slice(0, 27),
    transport: "streamable-http",
    url: new URL("/api/v1/runtime/" + path + "/" + versionId, origin).href,
    headers: { Authorization: "Bearer " + token, ...(agentVersionId ? { "X-Mothership-Agent-Version": agentVersionId } : {}) },
    // The platform can spend 65 seconds starting and negotiating a tool sandbox.
    startupTimeoutMs: 75_000,
    failOnStartupError: true,
    // The native bridge sanitizes connection diagnostics when expanding credentials.
    expandTemplates: true,
  });
  try {
    await handle.await();
    if (McpClient.connectionStatusOf(handle)?.current().state !== "connected") throw new Error("MCP not ready");
    return () => handle.dispose();
  } catch {
    await handle.dispose();
    throw new Error("Managed MCP connection unavailable");
  }
}

function configurations(ctx) {
  let value = hostResources.get(ctx.root);
  if (!value) hostResources.set(ctx.root, value = new Map());
  return value;
}

/** Updates all live generations of one Agent version, including sessions retained by DSH. */
export async function setAgentResources(ctx, agentVersionId, config) {
  const host = configurations(ctx);
  let state = host.get(agentVersionId);
  if (!state && !config) return;
  if (!state) host.set(agentVersionId, state = { config, instances: new Set() });
  state.config = config;
  await Promise.all([...state.instances].map((sync) => sync(config)));
  if (!config && state.instances.size === 0) host.delete(agentVersionId);
}

/** Mounts the enterprise resources of one immutable Agent preset version. */
export async function apply(ctx, { agentVersionId }) {
  const host = configurations(ctx);
  const state = host.get(agentVersionId);
  const key = scopeOf(ctx);
  if (!state?.config || !key) throw new Error("Managed Agent resource configuration unavailable");
  let scope, current;
  let disposeSkills;
  async function dispose() {
    await disposeSkills?.();
    disposeSkills = undefined;
    await scope?.dispose();
    scope = undefined;
    current = undefined;
  }
  async function sync(config) {
    const signature = config && JSON.stringify(config);
    if (signature === current) return;
    await dispose();
    if (!config) return;
    scope = createScope(ctx, key);
    try {
      disposeSkills = mountScopedSkills(scope.ctx, config.parents);
      const started = await Promise.allSettled([
        ...config.mcp.map((id) => mountScopedMcp(scope.ctx, id, agentVersionId)),
        ...(config.knowledge ?? []).map((id) => mountScopedMcp(scope.ctx, id, agentVersionId, "knowledge")),
        ...(config.extensionResources ?? []).map((id) => mountScopedMcp(scope.ctx, id, agentVersionId, "extensionResource")),
      ]);
      if (started.some(({ status }) => status === "rejected")) throw new Error("Managed Agent MCP connection unavailable");
      current = signature;
    } catch (error) {
      await dispose();
      throw error;
    }
  }
  ctx.effect(() => {
    state.instances.add(sync);
    return async () => {
      state.instances.delete(sync);
      if (!state.config && !state.instances.size) host.delete(agentVersionId);
      await dispose();
    };
  });
  await sync(state.config);
}
