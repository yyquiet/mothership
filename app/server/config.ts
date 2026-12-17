import { ConfigurationError } from "./operator-errors";
import { resolve } from "node:path";
import type { S3Config } from "@mothership/oss";
import { bareOrigin, deploymentOrigins, internalHttpPolicy } from "./internal-http";

/** Use identical origin checks when generating the deployment and starting the server. */
export function deploymentConfig(input: Record<string, string | undefined>) {
  const policy = internalHttpPolicy(input);
  const origins = deploymentOrigins(input, policy);
  const knowledgeSettings = knowledgeConfig(input, policy);
  return { ...origins, knowledgeSettings, knowledgeOidc: knowledgeOidcConfig(input, knowledgeSettings) };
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
    throw new ConfigurationError(
      "请同时设置 MOTHERSHIP_S3_ENDPOINT、MOTHERSHIP_S3_ACCESS_KEY 和 MOTHERSHIP_S3_SECRET_KEY。",
      "MOTHERSHIP_S3_ENDPOINT, MOTHERSHIP_S3_ACCESS_KEY and MOTHERSHIP_S3_SECRET_KEY must be configured together",
    );
  }
  const endpoint = URL.parse(rawEndpoint);
  const authority = /^https?:\/\/([^/?#\\]+)/i.exec(rawEndpoint)?.[1];
  // URL properties do not reveal empty userinfo, query and fragment delimiters.
  if (!endpoint || !authority || authority.includes("@") || /[?#\\\p{Cc}]/u.test(rawEndpoint) || rawEndpoint.trim() !== rawEndpoint) {
    throw new ConfigurationError(
      "请为 MOTHERSHIP_S3_ENDPOINT 使用不含凭据、查询参数和片段的 HTTP(S) 地址。",
      "Invalid MOTHERSHIP_S3_ENDPOINT. Use HTTP(S) without credentials, query or fragment.",
    );
  }
  for (const [field, value] of [["MOTHERSHIP_S3_ACCESS_KEY", accessKey], ["MOTHERSHIP_S3_SECRET_KEY", secretKey]] as const) {
    if (value.trim() !== value || /\p{Cc}/u.test(value))
      throw new ConfigurationError(
        `请移除 ${field} 中的首尾空白和控制字符。`,
        `Remove surrounding whitespace and control characters from ${field}.`,
      );
  }
  if (bucket.length < 3 || bucket.length > 63 || /^\d+\.\d+\.\d+\.\d+$/.test(bucket) ||
    !bucket.split(".").every(label => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label))) {
    throw new ConfigurationError(
      "请将 MOTHERSHIP_S3_BUCKET 设为 3 到 63 个字符的有效 S3 存储桶名。",
      "Use a valid S3 bucket name of 3 to 63 characters for MOTHERSHIP_S3_BUCKET.",
    );
  }
  if (!/^[a-z\d]+(?:-[a-z\d]+)*$/.test(region))
    throw new ConfigurationError(
      "MOTHERSHIP_S3_REGION 仅允许小写字母、数字和分隔用的短横线。",
      "Use lowercase letters, digits and hyphen separators for MOTHERSHIP_S3_REGION.",
    );
  if (pathStyle !== "true" && pathStyle !== "false")
    throw new ConfigurationError(
      "请将 MOTHERSHIP_S3_FORCE_PATH_STYLE 设为 true 或 false。",
      "Set MOTHERSHIP_S3_FORCE_PATH_STYLE to true or false.",
    );
  return { endpoint, region, bucket, accessKey, secretKey, forcePathStyle: pathStyle === "true" };
}

/** Resolves persistent resource storage and the trusted stdio runner image before startup. */
export function systemResourceConfig(input: Record<string, string | undefined> = process.env) {
  const artifactPath = input.MOTHERSHIP_SKILL_ARTIFACT_DIR ?? "data/skills";
  const mcpRunnerImage = input.MOTHERSHIP_MCP_RUNNER_IMAGE ?? "mothership-mcp-runner:1.0.0";
  if (!artifactPath.trim() || artifactPath.includes("\0"))
    throw new ConfigurationError(
      "请为 MOTHERSHIP_SKILL_ARTIFACT_DIR 设置有效的非空目录路径。",
      "Set MOTHERSHIP_SKILL_ARTIFACT_DIR to a valid nonempty directory path.",
    );
  if (mcpRunnerImage.length > 512 || mcpRunnerImage.includes("://") || !/^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]*$/.test(mcpRunnerImage))
    throw new ConfigurationError(
      "请为 MOTHERSHIP_MCP_RUNNER_IMAGE 设置不含协议前缀的有效镜像名。",
      "Set MOTHERSHIP_MCP_RUNNER_IMAGE to a valid image reference without a URL scheme.",
    );
  return { artifactRoot: resolve(artifactPath), mcpRunnerImage, maxRequestBodySize: 256 * 1024 * 1024 };
}

const positive = (key: string, fallback: number) => {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new ConfigurationError(`请将 ${key} 设为正数。`, `${key} must be positive`);
  return value;
};

/** Refuse to enable verified workspaces without the runtime their Bootstrap will require. */
export function cloudRuntimeDirectory(persistent: boolean, input: Record<string, string | undefined> = process.env) {
  const dir = input.MOTHERSHIP_DSH_RELEASE_DIR ?? (input.NODE_ENV === "production" ? "/app/releases/cloud-dsh/current" : undefined);
  if (persistent && (!input.WORKBENCH_DOMAIN || !dir?.trim())) {
    throw new ConfigurationError(
      "云端工作台需要 WORKBENCH_DOMAIN 和 MOTHERSHIP_DSH_RELEASE_DIR。请先运行 ./scripts/stack build-dsh-release。",
      "Cloud workspaces require WORKBENCH_DOMAIN and MOTHERSHIP_DSH_RELEASE_DIR. Run ./scripts/stack build-dsh-release first.",
    );
  }
  return input.WORKBENCH_DOMAIN ? dir : undefined;
}

export function sandboxConfig() {
  const { CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL, DSH_IMAGE } = process.env;
  if (![CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL, DSH_IMAGE].some(Boolean)) return null;
  if (!CLUSTER_URL || !CLUSTER_KEY || !CLUSTER_POOL || !DSH_IMAGE) {
    throw new ConfigurationError(
      "请同时设置 CLUSTER_URL、CLUSTER_KEY、CLUSTER_POOL 和 DSH_IMAGE。",
      "CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL and DSH_IMAGE must be configured together",
    );
  }
  const url = URL.parse(CLUSTER_URL);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new ConfigurationError(
      "请为 CLUSTER_URL 使用不含凭据的 HTTP(S) 地址。",
      "Set CLUSTER_URL to an HTTP(S) URL without credentials.",
    );
  const images = [...new Set([DSH_IMAGE, ...(process.env.DSH_ALLOWED_IMAGES ?? "").split(",").map(s => s.trim()).filter(Boolean)])];
  if (images.some(image => image.length>512 || !/^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]*$/.test(image)))
    throw new ConfigurationError(
      "请检查 DSH_IMAGE 和 DSH_ALLOWED_IMAGES 中的镜像引用。",
      "Check image references in DSH_IMAGE and DSH_ALLOWED_IMAGES.",
    );
  const nodeId = process.env.CLUSTER_NODE ?? "local-node";
  const toolPoolId = process.env.TOOL_CLUSTER_POOL ?? "tool-default";
  const toolNodeId = process.env.TOOL_CLUSTER_NODE ?? "tool-local-node";
  if ([CLUSTER_POOL,nodeId,toolPoolId,toolNodeId].some(id => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(id)))
    throw new ConfigurationError(
      "请核对工作台和工具的资源池与节点标识，使用字母、数字、点、下划线或短横线。",
      "Check pool and node IDs. Use letters, digits, dots, underscores or hyphens.",
    );
  if (CLUSTER_POOL === toolPoolId || nodeId === toolNodeId)
    throw new ConfigurationError(
      "请为工作台和工具配置不同的内置资源池标识和节点标识。",
      "Workspace and tool builtin identities must be distinct",
    );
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
    throw new ConfigurationError(
      "请同时设置 LITELLM_URL 和 LITELLM_API_KEY。",
      "Set LITELLM_URL and LITELLM_API_KEY together.",
    );
  const baseURL = URL.parse(LITELLM_URL.endsWith("/") ? LITELLM_URL : LITELLM_URL + "/");
  if (!baseURL || !["https:", "http:"].includes(baseURL.protocol) || baseURL.username || baseURL.password || baseURL.search || baseURL.hash)
    throw new ConfigurationError(
      "请为 LITELLM_URL 使用不含凭据、查询参数和片段的 HTTP(S) 地址。",
      "Set LITELLM_URL to an HTTP(S) URL without credentials, query or fragment.",
    );
  return { baseURL, key: LITELLM_API_KEY };
}

/** Reads the optional external knowledge service without contacting it during platform startup. */
export function knowledgeConfig(input: Record<string, string | undefined> = process.env, policy = internalHttpPolicy(input)) {
  const provider = input.KNOWLEDGE_PROVIDER ?? (input.WEKNORA_URL ? "weknora" : "disabled");
  if (provider === "disabled") return null;
  if (provider !== "weknora")
    throw new ConfigurationError(
      "请将 KNOWLEDGE_PROVIDER 设为 weknora 或 disabled。",
      "Set KNOWLEDGE_PROVIDER to weknora or disabled.",
    );
  const { WEKNORA_URL, WEKNORA_API_KEY, WEKNORA_FRONTEND_URL } = input;
  if (!WEKNORA_URL || !WEKNORA_API_KEY?.trim() || !WEKNORA_FRONTEND_URL || /[\r\n\0]/.test(WEKNORA_API_KEY)) {
    throw new ConfigurationError(
      "请同时设置 WEKNORA_URL、WEKNORA_API_KEY 和 WEKNORA_FRONTEND_URL，密钥必须为非空单行。",
      "WEKNORA_URL, WEKNORA_API_KEY and WEKNORA_FRONTEND_URL must be configured together",
    );
  }

  const instanceId = input.WEKNORA_INSTANCE_ID ?? "weknora";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(instanceId))
    throw new ConfigurationError(
      "请为 WEKNORA_INSTANCE_ID 设置最长 64 个字符的有效实例标识。",
      "Set WEKNORA_INSTANCE_ID to a valid identifier of up to 64 characters.",
    );
  const workspaceId = input.WEKNORA_WORKSPACE_ID;
  if (workspaceId && !/^[1-9][0-9]*$/.test(workspaceId))
    throw new ConfigurationError(
      "请将 WEKNORA_WORKSPACE_ID 设为正整数。",
      "Set WEKNORA_WORKSPACE_ID to a positive integer.",
    );
  const endpointId = input.WEKNORA_MCP_ENDPOINT_ID, mcpToken = input.WEKNORA_MCP_TOKEN;
  if (endpointId || mcpToken) {
    if (!endpointId || !/^[a-zA-Z0-9_-]{1,160}$/.test(endpointId) || !mcpToken || mcpToken.length < 16 || /[\r\n\0]/.test(mcpToken))
      throw new ConfigurationError(
        "请核对 WEKNORA_MCP_ENDPOINT_ID 并提供至少 16 个字符的单行 WEKNORA_MCP_TOKEN。",
        "Check WEKNORA_MCP_ENDPOINT_ID and provide a single-line WEKNORA_MCP_TOKEN of at least 16 characters.",
      );
  }
  const frontendURL = policy.origin("WEKNORA_FRONTEND_URL", WEKNORA_FRONTEND_URL);
  // The native gateway checks the existing host-only platform cookie on every browser request.
  const platform = input.MOTHERSHIP_URL && policy.origin("MOTHERSHIP_URL", input.MOTHERSHIP_URL);
  if (platform && frontendURL.hostname !== platform.hostname) {
    throw new ConfigurationError(
      "请让 WEKNORA_FRONTEND_URL 和 MOTHERSHIP_URL 使用相同的主机名。",
      "WEKNORA_FRONTEND_URL must share the MOTHERSHIP_URL hostname for protected console access",
    );
  }
  if (platform && frontendURL.protocol !== platform.protocol)
    throw new ConfigurationError(
      "请让 WEKNORA_FRONTEND_URL 和 MOTHERSHIP_URL 使用相同的协议。",
      "WEKNORA_FRONTEND_URL must share the MOTHERSHIP_URL protocol",
    );
  return { baseURL: bareOrigin(WEKNORA_URL, "WEKNORA_URL"), key: WEKNORA_API_KEY,
    frontendURL, instanceId, ...(workspaceId && { workspaceId }), ...(endpointId && mcpToken ? { mcp: { endpointId, token: mcpToken } } : {}) };
}

/** Enables only the registered native frontend callback, independently of the regular account login. */
export function knowledgeOidcConfig(input: Record<string, string | undefined>, knowledge: ReturnType<typeof knowledgeConfig>) {
  const clientId = input.WEKNORA_OIDC_CLIENT_ID, clientSecret = input.WEKNORA_OIDC_CLIENT_SECRET;
  if (!knowledge || !clientId && !clientSecret) return undefined;
  if (!clientId?.trim() || !clientSecret?.trim() || /[\r\n\0]/.test(clientId + clientSecret)) {
    throw new ConfigurationError(
      "请同时设置非空的单行 WEKNORA_OIDC_CLIENT_ID 和 WEKNORA_OIDC_CLIENT_SECRET。",
      "Set both WEKNORA_OIDC_CLIENT_ID and WEKNORA_OIDC_CLIENT_SECRET to nonempty single-line values.",
    );
  }
  return { clientId, clientSecret,
    ...(knowledge.frontendURL.protocol === "http:" && { trustedHttpOrigin: knowledge.frontendURL.origin }),
    redirectURI: new URL("/api/v1/auth/oidc/callback", knowledge.frontendURL).href };
}
