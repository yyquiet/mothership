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
  return {
    url, key: CLUSTER_KEY, poolId: CLUSTER_POOL, image: DSH_IMAGE,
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

/** Reads the LiteLLM upstream and the deployer's fixed allowlist of model aliases. */
export function modelGatewayConfig() {
  const { LITELLM_URL, LITELLM_API_KEY, LITELLM_MODELS } = process.env;
  if (!LITELLM_URL && !LITELLM_API_KEY && !LITELLM_MODELS) return null;
  if (!LITELLM_URL || !LITELLM_API_KEY || !LITELLM_MODELS) throw new Error("LiteLLM URL, key and model catalog must be configured together");
  const baseURL = new URL(LITELLM_URL.endsWith("/") ? LITELLM_URL : LITELLM_URL + "/");
  if (!["https:", "http:"].includes(baseURL.protocol) || baseURL.username || baseURL.password || baseURL.search || baseURL.hash)
    throw new Error("Invalid LITELLM_URL");
  const aliases = new Set(LITELLM_MODELS.split(",").map((value) => value.trim()));
  if ([...aliases].some((value) => !/^[A-Za-z0-9_.:/-]{1,150}$/.test(value))) throw new Error("Invalid LITELLM_MODELS");
  return { baseURL, key: LITELLM_API_KEY, aliases };
}
