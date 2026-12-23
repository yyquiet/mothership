import { ConfigurationError } from "./operator-errors";
import { resolve } from "node:path";
import type { S3Config } from "@mothership/oss";
import { bareOrigin, deploymentOrigins, internalHttpPolicy } from "./internal-http";

/** Use identical origin checks when generating the deployment and starting the server. */
export function deploymentConfig(input: Record<string, string | undefined>) {
  const policy = internalHttpPolicy(input);
  const origins = deploymentOrigins(input, policy);
  const knowledgeSettings = knowledgeConfig(input, policy);
  const redisUrl = input.MOTHERSHIP_WORKBENCH_REDIS_URL || undefined;
  if (redisUrl) {
    const url = URL.parse(redisUrl);
    if (!url || !["redis:", "rediss:"].includes(url.protocol) || !url.hostname || url.port === "0" ||
        !/^\/?\d*$/.test(url.pathname) || /[?#\\\s\p{Cc}]/u.test(redisUrl))
      throw new ConfigurationError("CONFIG_WORKBENCH_REDIS_URL_INVALID");
  }
  return { ...origins, redisUrl, knowledgeSettings, knowledgeOidc: knowledgeOidcConfig(input, knowledgeSettings) };
}

/** Reads the optional server-only object store connection before startup. */
export function storageConfig(input: Record<string, string | undefined> = process.env): S3Config | null {
  const {
    MOTHERSHIP_S3_ENDPOINT: rawEndpoint, MOTHERSHIP_S3_ACCESS_KEY: accessKey, MOTHERSHIP_S3_SECRET_KEY: secretKey,
    MOTHERSHIP_S3_BUCKET: bucket = "mothership", MOTHERSHIP_S3_REGION: region = "us-east-1",
    MOTHERSHIP_S3_FORCE_PATH_STYLE: pathStyle = "true",
  } = input;
  if ([rawEndpoint, accessKey, secretKey, input.MOTHERSHIP_S3_BUCKET, input.MOTHERSHIP_S3_REGION,
    input.MOTHERSHIP_S3_FORCE_PATH_STYLE].every(value => value === undefined)) return null;

  if (!rawEndpoint || !accessKey || !secretKey) {
    throw new ConfigurationError("CONFIG_S3_INCOMPLETE");
  }
  const endpoint = URL.parse(rawEndpoint);
  const authority = /^https?:\/\/([^/?#\\]+)/i.exec(rawEndpoint)?.[1];
  // URL properties do not reveal empty userinfo, query and fragment delimiters.
  if (!endpoint || !authority || authority.includes("@") || /[?#\\\p{Cc}]/u.test(rawEndpoint) || rawEndpoint.trim() !== rawEndpoint) {
    throw new ConfigurationError("CONFIG_S3_ENDPOINT_INVALID");
  }
  for (const [field, value] of [["MOTHERSHIP_S3_ACCESS_KEY", accessKey], ["MOTHERSHIP_S3_SECRET_KEY", secretKey]] as const) {
    if (value.trim() !== value || /\p{Cc}/u.test(value))
      throw new ConfigurationError("CONFIG_S3_CREDENTIAL_INVALID", field);
  }
  if (bucket.length < 3 || bucket.length > 63 || /^\d+\.\d+\.\d+\.\d+$/.test(bucket) ||
    !bucket.split(".").every(label => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label))) {
    throw new ConfigurationError("CONFIG_S3_BUCKET_INVALID");
  }
  if (!/^[a-z\d]+(?:-[a-z\d]+)*$/.test(region))
    throw new ConfigurationError("CONFIG_S3_REGION_INVALID");
  if (pathStyle !== "true" && pathStyle !== "false")
    throw new ConfigurationError("CONFIG_S3_PATH_STYLE_INVALID");
  return { endpoint, region, bucket, accessKey, secretKey, forcePathStyle: pathStyle === "true" };
}

/** Resolves persistent resource storage and the trusted stdio runner image before startup. */
export function systemResourceConfig(input: Record<string, string | undefined> = process.env) {
  const artifactPath = input.MOTHERSHIP_SKILL_ARTIFACT_DIR ?? "data/skills";
  const mcpRunnerImage = input.MOTHERSHIP_MCP_RUNNER_IMAGE ?? "mothership-mcp-runner:1.0.0";
  if (!artifactPath.trim() || artifactPath.includes("\0"))
    throw new ConfigurationError("CONFIG_SKILL_ARTIFACT_DIR_INVALID");
  if (mcpRunnerImage.length > 512 || mcpRunnerImage.includes("://") || !/^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]*$/.test(mcpRunnerImage))
    throw new ConfigurationError("CONFIG_MCP_RUNNER_IMAGE_INVALID");
  return { artifactRoot: resolve(artifactPath), mcpRunnerImage, maxRequestBodySize: 256 * 1024 * 1024 };
}

const positive = (key: string, fallback: number) => {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new ConfigurationError("CONFIG_SANDBOX_LIMIT_INVALID", key);
  return value;
};

/** Refuse to enable verified workspaces without the runtime their Bootstrap will require. */
export function cloudRuntimeDirectory(persistent: boolean, input: Record<string, string | undefined> = process.env) {
  const dir = input.MOTHERSHIP_DSH_RELEASE_DIR ?? (input.NODE_ENV === "production" ? "/app/releases/cloud-dsh/current" : undefined);
  if (persistent && (!input.WORKBENCH_DOMAIN || !dir?.trim())) {
    throw new ConfigurationError("CONFIG_CLOUD_WORKSPACE_INCOMPLETE");
  }
  return input.WORKBENCH_DOMAIN ? dir : undefined;
}

export function sandboxConfig() {
  const { CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL, DSH_IMAGE } = process.env;
  if (![CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL, DSH_IMAGE].some(Boolean)) return null;
  if (!CLUSTER_URL || !CLUSTER_KEY || !CLUSTER_POOL || !DSH_IMAGE) {
    throw new ConfigurationError("CONFIG_CLUSTER_INCOMPLETE");
  }
  const url = URL.parse(CLUSTER_URL);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new ConfigurationError("CONFIG_CLUSTER_URL_INVALID");
  const images = [...new Set([DSH_IMAGE, ...(process.env.DSH_ALLOWED_IMAGES ?? "").split(",").map(s => s.trim()).filter(Boolean)])];
  if (images.some(image => image.length>512 || !/^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]*$/.test(image)))
    throw new ConfigurationError("CONFIG_DSH_IMAGE_INVALID");
  const nodeId = process.env.CLUSTER_NODE ?? "local-node";
  const toolPoolId = process.env.TOOL_CLUSTER_POOL ?? "tool-default";
  const toolNodeId = process.env.TOOL_CLUSTER_NODE ?? "tool-local-node";
  if ([CLUSTER_POOL,nodeId,toolPoolId,toolNodeId].some(id => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(id)))
    throw new ConfigurationError("CONFIG_CLUSTER_RESOURCE_ID_INVALID");
  if (CLUSTER_POOL === toolPoolId || nodeId === toolNodeId)
    throw new ConfigurationError("CONFIG_CLUSTER_ID_CONFLICT");
  return {
    url, key: CLUSTER_KEY, poolId: CLUSTER_POOL, nodeId, toolPoolId, toolNodeId, image: DSH_IMAGE,
    images,
    cpu: positive("SANDBOX_CPU", 1), memoryMb: positive("SANDBOX_MEMORY_MB", 1024), diskGb: positive("SANDBOX_DISK_GB", 5),
    persistent: process.env.SANDBOX_VERIFIED_PERSISTENCE === "true",
  };
}

/** Reads the private LiteLLM management connection; the system catalog is persisted by models. */
export function modelGatewayConfig() {
  const { LITELLM_URL, LITELLM_API_KEY } = process.env;
  if (!LITELLM_URL && !LITELLM_API_KEY) return null;
  if (!LITELLM_URL || !LITELLM_API_KEY)
    throw new ConfigurationError("CONFIG_LITELLM_INCOMPLETE");
  const baseURL = URL.parse(LITELLM_URL.endsWith("/") ? LITELLM_URL : LITELLM_URL + "/");
  if (!baseURL || !["https:", "http:"].includes(baseURL.protocol) || baseURL.username || baseURL.password || baseURL.search || baseURL.hash)
    throw new ConfigurationError("CONFIG_LITELLM_URL_INVALID");
  return { baseURL, key: LITELLM_API_KEY };
}

/** Reads the optional external knowledge service without contacting it during platform startup. */
export function knowledgeConfig(input: Record<string, string | undefined> = process.env, policy = internalHttpPolicy(input)) {
  const provider = input.KNOWLEDGE_PROVIDER ?? (input.WEKNORA_URL ? "weknora" : "disabled");
  if (provider === "disabled") return null;
  if (provider !== "weknora")
    throw new ConfigurationError("CONFIG_KNOWLEDGE_PROVIDER_INVALID");
  const { WEKNORA_URL, WEKNORA_API_KEY, WEKNORA_FRONTEND_URL } = input;
  if (!WEKNORA_URL || !WEKNORA_API_KEY || !WEKNORA_FRONTEND_URL) {
    throw new ConfigurationError("CONFIG_WEKNORA_INCOMPLETE");
  }

  if (!WEKNORA_API_KEY.trim() || /[\r\n\0]/.test(WEKNORA_API_KEY))
    throw new ConfigurationError("CONFIG_WEKNORA_API_KEY_INVALID");
  const instanceId = input.WEKNORA_INSTANCE_ID ?? "weknora";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(instanceId))
    throw new ConfigurationError("CONFIG_WEKNORA_INSTANCE_ID_INVALID");
  const workspaceId = input.WEKNORA_WORKSPACE_ID;
  if (workspaceId && !/^[1-9][0-9]*$/.test(workspaceId))
    throw new ConfigurationError("CONFIG_WEKNORA_WORKSPACE_ID_INVALID");
  const endpointId = input.WEKNORA_MCP_ENDPOINT_ID, mcpToken = input.WEKNORA_MCP_TOKEN;
  if (endpointId || mcpToken) {
    if (!endpointId || !mcpToken) throw new ConfigurationError("CONFIG_WEKNORA_MCP_INCOMPLETE");
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(endpointId))
      throw new ConfigurationError("CONFIG_WEKNORA_MCP_INVALID", "WEKNORA_MCP_ENDPOINT_ID");
    if (mcpToken.length < 16 || /[\r\n\0]/.test(mcpToken))
      throw new ConfigurationError("CONFIG_WEKNORA_MCP_INVALID", "WEKNORA_MCP_TOKEN");
  }
  const frontendURL = policy.origin("WEKNORA_FRONTEND_URL", WEKNORA_FRONTEND_URL);
  // The native gateway checks the existing host-only platform cookie on every browser request.
  const platform = input.MOTHERSHIP_URL && policy.origin("MOTHERSHIP_URL", input.MOTHERSHIP_URL);
  if (platform && frontendURL.hostname !== platform.hostname) {
    throw new ConfigurationError("CONFIG_WEKNORA_HOST_MISMATCH");
  }
  if (platform && frontendURL.protocol !== platform.protocol)
    throw new ConfigurationError("CONFIG_WEKNORA_PROTOCOL_MISMATCH");
  return { baseURL: bareOrigin(WEKNORA_URL, "WEKNORA_URL"), key: WEKNORA_API_KEY,
    frontendURL, instanceId, ...(workspaceId && { workspaceId }), ...(endpointId && mcpToken ? { mcp: { endpointId, token: mcpToken } } : {}) };
}

/** Enables only the registered native frontend callback, independently of the regular account login. */
export function knowledgeOidcConfig(input: Record<string, string | undefined>, knowledge: ReturnType<typeof knowledgeConfig>) {
  const clientId = input.WEKNORA_OIDC_CLIENT_ID, clientSecret = input.WEKNORA_OIDC_CLIENT_SECRET;
  if (!knowledge || !clientId && !clientSecret) return undefined;
  if (!clientId?.trim() || !clientSecret?.trim() || /[\r\n\0]/.test(clientId + clientSecret)) {
    throw new ConfigurationError("CONFIG_WEKNORA_OIDC_INVALID");
  }
  return { clientId, clientSecret,
    ...(knowledge.frontendURL.protocol === "http:" && { trustedHttpOrigin: knowledge.frontendURL.origin }),
    redirectURI: new URL("/api/v1/auth/oidc/callback", knowledge.frontendURL).href };
}
