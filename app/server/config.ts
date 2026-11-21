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
