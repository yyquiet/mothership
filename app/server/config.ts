import { resolve } from "node:path";

/** Resolves persistent resource storage and the trusted stdio runner image before startup. */
export function systemResourceConfig(input: Record<string, string | undefined> = process.env) {
  const artifactPath = input.MOTHERSHIP_SKILL_ARTIFACT_DIR ?? "data/skills";
  const mcpRunnerImage = input.MOTHERSHIP_MCP_RUNNER_IMAGE ?? "mothership-mcp-runner:1.0.0";
  if (!artifactPath.trim() || artifactPath.includes("\0")) throw new Error("Invalid MOTHERSHIP_SKILL_ARTIFACT_DIR");
  if (mcpRunnerImage.length > 512 || mcpRunnerImage.includes("://") || !/^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]*$/.test(mcpRunnerImage))
    throw new Error("Invalid MOTHERSHIP_MCP_RUNNER_IMAGE");
  return { artifactRoot: resolve(artifactPath), mcpRunnerImage, maxRequestBodySize: 256 * 1024 * 1024 };
}

const positive = (key: string, fallback: number) => {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be positive`);
  return value;
};

export function sandboxConfig() {
  const { CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL, DSH_IMAGE } = process.env;
  if (![CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL, DSH_IMAGE].some(Boolean)) return null;
  if (!CLUSTER_URL || !CLUSTER_KEY || !CLUSTER_POOL || !DSH_IMAGE) {
    throw new Error("CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL and DSH_IMAGE must be configured together");
  }
  const url = new URL(CLUSTER_URL);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid CLUSTER_URL");
  const images = [...new Set([DSH_IMAGE, ...(process.env.DSH_ALLOWED_IMAGES ?? "").split(",").map(s => s.trim()).filter(Boolean)])];
  if (images.some(image => image.length>512 || !/^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]*$/.test(image))) throw new Error("Invalid DSH compatible image reference");
  const nodeId = process.env.CLUSTER_NODE ?? "local-node";
  const toolPoolId = process.env.TOOL_CLUSTER_POOL ?? "tool-default";
  const toolNodeId = process.env.TOOL_CLUSTER_NODE ?? "tool-local-node";
  if ([CLUSTER_POOL,nodeId,toolPoolId,toolNodeId].some(id => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(id)))
    throw new Error("Invalid resource pool or node identifier");
  if (CLUSTER_POOL === toolPoolId || nodeId === toolNodeId) throw new Error("Workspace and tool builtin identities must be distinct");
  return {
    url, key: CLUSTER_KEY, poolId: CLUSTER_POOL, nodeId, toolPoolId, toolNodeId, image: DSH_IMAGE,
    images,
    cpu: positive("SANDBOX_CPU", 1), memoryMb: positive("SANDBOX_MEMORY_MB", 1024), diskGb: positive("SANDBOX_DISK_GB", 5),
    persistent: process.env.SANDBOX_VERIFIED_PERSISTENCE === "true",
  };
}

/** Validates an explicitly configured runtime origin reachable from sandboxes. */
export function runtimeOrigin() {
  const raw = process.env.MOTHERSHIP_RESOURCE_ORIGIN;
  if (!raw) return undefined;
  const url = new URL(raw);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && process.env.MOTHERSHIP_INTERNAL_HTTP === "true")) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid MOTHERSHIP_RESOURCE_ORIGIN");
  return url;
}

/** Reads the private LiteLLM management connection; the system catalog is persisted by models. */
export function modelGatewayConfig() {
  const { LITELLM_URL, LITELLM_API_KEY, LITELLM_MODELS } = process.env;
  if (!LITELLM_URL && !LITELLM_API_KEY && !LITELLM_MODELS) return null;
  if (!LITELLM_URL || !LITELLM_API_KEY) throw new Error("LiteLLM URL and management key must be configured together");
  const baseURL = new URL(LITELLM_URL.endsWith("/") ? LITELLM_URL : LITELLM_URL + "/");
  if (!["https:", "http:"].includes(baseURL.protocol) || baseURL.username || baseURL.password || baseURL.search || baseURL.hash)
    throw new Error("Invalid LITELLM_URL");
  const aliases = new Set((LITELLM_MODELS ?? "").split(",").map((value) => value.trim()).filter(Boolean));
  if ([...aliases].some((value) => !/^[A-Za-z0-9_.:/-]{1,150}$/.test(value))) throw new Error("Invalid LITELLM_MODELS");
  return { baseURL, key: LITELLM_API_KEY, aliases };
}

/** Reads the optional external knowledge service without contacting it during platform startup. */
export function knowledgeConfig(input: Record<string, string | undefined> = process.env) {
  const provider = input.KNOWLEDGE_PROVIDER ?? (input.WEKNORA_URL ? "weknora" : "disabled");
  if (provider === "disabled") return null;
  if (provider !== "weknora") throw new Error("Unsupported KNOWLEDGE_PROVIDER");
  const { WEKNORA_URL, WEKNORA_API_KEY, WEKNORA_FRONTEND_URL } = input;
  if (!WEKNORA_URL || !WEKNORA_API_KEY?.trim() || !WEKNORA_FRONTEND_URL || /[\r\n\0]/.test(WEKNORA_API_KEY)) {
    throw new Error("WEKNORA_URL, WEKNORA_API_KEY and WEKNORA_FRONTEND_URL must be configured together");
  }
  const checkedURL = (value: string, field: string) => {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      throw new Error(`Invalid ${field}`);
    }
    return url;
  };
  const instanceId = input.WEKNORA_INSTANCE_ID ?? "weknora";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(instanceId)) throw new Error("Invalid WEKNORA_INSTANCE_ID");
  const workspaceId = input.WEKNORA_WORKSPACE_ID;
  if (workspaceId && !/^[1-9][0-9]*$/.test(workspaceId)) throw new Error("Invalid WEKNORA_WORKSPACE_ID");
  const endpointId = input.WEKNORA_MCP_ENDPOINT_ID, mcpToken = input.WEKNORA_MCP_TOKEN;
  if (endpointId || mcpToken) {
    if (!endpointId || !/^[a-zA-Z0-9_-]{1,160}$/.test(endpointId) || !mcpToken || mcpToken.length < 16 || /[\r\n\0]/.test(mcpToken))
      throw new Error("WEKNORA_MCP_ENDPOINT_ID and WEKNORA_MCP_TOKEN must be configured together");
  }
  const frontendURL = checkedURL(WEKNORA_FRONTEND_URL, "WEKNORA_FRONTEND_URL");
  // The native gateway checks the existing host-only platform cookie on every browser request.
  if (input.MOTHERSHIP_URL && frontendURL.hostname !== new URL(input.MOTHERSHIP_URL).hostname) {
    throw new Error("WEKNORA_FRONTEND_URL must share the MOTHERSHIP_URL hostname for protected console access");
  }
  return { baseURL: checkedURL(WEKNORA_URL, "WEKNORA_URL"), key: WEKNORA_API_KEY,
    frontendURL, instanceId, ...(workspaceId && { workspaceId }), ...(endpointId && mcpToken ? { mcp: { endpointId, token: mcpToken } } : {}) };
}

/** Enables only the registered native frontend callback, independently of the regular account login. */
export function knowledgeOidcConfig(input: Record<string, string | undefined>, knowledge: ReturnType<typeof knowledgeConfig>) {
  const clientId = input.WEKNORA_OIDC_CLIENT_ID, clientSecret = input.WEKNORA_OIDC_CLIENT_SECRET;
  if (!knowledge || !clientId && !clientSecret) return undefined;
  if (!clientId?.trim() || !clientSecret?.trim() || /[\r\n\0]/.test(clientId + clientSecret)) {
    throw new Error("WeKnora OIDC client ID and secret must be configured together");
  }
  return { clientId, clientSecret, redirectURI: new URL("/api/v1/auth/oidc/callback", knowledge.frontendURL).href };
}
