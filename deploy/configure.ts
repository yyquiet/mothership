import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/** Writes operator-owned secrets and derives host/container configuration from one input. */
export async function configure(input: Record<string, string> = {}) {
  const secret = () => crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  const demo = input.COMPOSE_PROFILES === "demo";
  const values: Record<string, string> = {
    DEV_HOST_ADDRESS: process.env.STACK_DEV_HOST_ADDRESS ?? "host.docker.internal", COMPOSE_PROJECT_NAME: "mothership", COMPOSE_PROFILES: "", APP_BIND: "127.0.0.1",
    WEB_PORT: "5173", API_PORT: "3000", WORKBENCH_PORT: "3001", WORKBENCH_PUBLIC_PORT: "3001", POSTGRES_PORT: "15432",
    CLUSTER_PORT: "19228", NODE_PORT: "19229", GATEWAY_PORT: "14000", DEMO_PORT: "39224",
    SANDBOX_BRIDGE_CIDR: "172.30.0.1/24", SANDBOX_PORT_MIN: "19230", SANDBOX_PORT_MAX: "19330",
    POSTGRES_DB: "mothership", POSTGRES_PASSWORD: secret(), BETTER_AUTH_SECRET: secret(),
    CLUSTER_KEY: secret(), CLUSTER_ENCRYPTION_KEY: secret().slice(0, 32), NODE_KEY: secret(), FRP_TOKEN: secret(),
    CLUSTER_POOL: "default", NODE_ID: "local-node", NODE_CPU: "8", NODE_MEMORY_MB: "16384", NODE_DISK_GB: "100",
    DSH_IMAGE: "mothership-dsh:local", ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: secret().slice(0, 24),
    LITELLM_API_KEY: `sk-${secret()}`, MODEL_ALIAS: demo ? "preview/assistant" : "enterprise/assistant",
    MODEL_ID: demo ? "openai/preview/assistant" : "deepseek/deepseek-chat",
    MODEL_API_BASE: demo ? "http://demo:8080/v1" : "https://api.deepseek.com/v1",
    MODEL_API_KEY: demo ? secret() : "", MOTHERSHIP_MCP_KEY_PREVIEW: demo ? secret() : "",
    WORKBENCH_DOMAIN: "localhost", WORKBENCH_HTTP: "true", MOTHERSHIP_INTERNAL_HTTP: "true",
    SANDBOX_VERIFIED_PERSISTENCE: "false",
    ...input,
  };
  const port = (name: string) => {
    if (!/^\d+$/.test(values[name]!) || Number(values[name]) < 1 || Number(values[name]) > 65535)
      throw new Error(`${name} must be a TCP port`);
    return values[name];
  };
  for (const key of ["WEB_PORT", "API_PORT", "WORKBENCH_PORT", "WORKBENCH_PUBLIC_PORT", "POSTGRES_PORT", "CLUSTER_PORT", "NODE_PORT", "GATEWAY_PORT", "DEMO_PORT", "SANDBOX_PORT_MIN", "SANDBOX_PORT_MAX"]) port(key);
  if (Number(values.SANDBOX_PORT_MAX) - Number(values.SANDBOX_PORT_MIN) < 100) throw new Error("OpenSandbox needs a range of at least 100 ports");
  if (new TextEncoder().encode(values.CLUSTER_ENCRYPTION_KEY).length !== 32) throw new Error("Cluster encryption key must be 32 bytes");
  // These values are interpolated into PostgreSQL URLs and TOML, so keep them URL-safe.
  for (const key of ["POSTGRES_PASSWORD", "POSTGRES_DB", "NODE_KEY"])
    if (!/^[A-Za-z0-9_-]+$/.test(values[key]!)) throw new Error(`${key} must contain only letters, numbers, _ and -`);
  const consoleOrigin = values.MOTHERSHIP_URL ?? `http://localhost:${values.WEB_PORT}`;
  const resourceOrigin = values.MOTHERSHIP_RESOURCE_ORIGIN ?? `http://${values.SANDBOX_BRIDGE_CIDR!.split("/")[0]}:3002`;
  const demoEndpoint = (origin: string) => JSON.stringify({ preview: {
    url: `${origin}/mcp`, organizations: ["*"], keyEnv: "MOTHERSHIP_MCP_KEY_PREVIEW",
  } });
  values.CONTAINER_MCP_ENDPOINTS ??= demo ? demoEndpoint("http://demo:8080") : "{}";
  const app: Record<string, string> = {
    HOST: "0.0.0.0", PORT: values.API_PORT!, WEB_PORT: values.WEB_PORT!, WEB_HOST: "127.0.0.1",
    VITE_API_TARGET: `http://127.0.0.1:${values.API_PORT}`,
    DATABASE_URL: `postgres://mothership:${values.POSTGRES_PASSWORD}@127.0.0.1:${values.POSTGRES_PORT}/${values.POSTGRES_DB}`,
    BETTER_AUTH_SECRET: values.BETTER_AUTH_SECRET!, MOTHERSHIP_URL: consoleOrigin,
    CLUSTER_URL: `http://127.0.0.1:${values.CLUSTER_PORT}`, CLUSTER_KEY: values.CLUSTER_KEY!, CLUSTER_POOL: values.CLUSTER_POOL!, DSH_IMAGE: values.DSH_IMAGE!,
    WORKBENCH_DOMAIN: values.WORKBENCH_DOMAIN!, WORKBENCH_PORT: values.WORKBENCH_PORT!, WORKBENCH_PUBLIC_PORT: values.WORKBENCH_PUBLIC_PORT!, WORKBENCH_HTTP: values.WORKBENCH_HTTP!,
    MOTHERSHIP_RESOURCE_ORIGIN: resourceOrigin, MOTHERSHIP_INTERNAL_HTTP: values.MOTHERSHIP_INTERNAL_HTTP!,
    LITELLM_URL: `http://127.0.0.1:${values.GATEWAY_PORT}/v1/`, LITELLM_API_KEY: values.LITELLM_API_KEY!, LITELLM_MODELS: values.LITELLM_MODELS ?? values.MODEL_ALIAS!,
    MOTHERSHIP_MCP_ENDPOINTS: values.MOTHERSHIP_MCP_ENDPOINTS ?? (demo ? demoEndpoint(`http://127.0.0.1:${values.DEMO_PORT}`) : "{}"),
    ADMIN_EMAIL: values.ADMIN_EMAIL!, ADMIN_PASSWORD: values.ADMIN_PASSWORD!,
    SANDBOX_VERIFIED_PERSISTENCE: values.SANDBOX_VERIFIED_PERSISTENCE!,
  };
  for (const [key, value] of Object.entries(values)) if (key.startsWith("MOTHERSHIP_MCP_KEY_")) app[key] = value;
  const encode = (record: Record<string, string>) => Object.entries(record).map(([key, value]) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || /[\n\r\0']/.test(value)) throw new Error(`Unsupported characters in ${key}`);
    return `${key}='${value}'`;
  }).join("\n") + "\n";
  await mkdir("deploy/private", { recursive: true, mode: 0o700 });
  await writeFile(resolve(process.env.STACK_ENV ?? "deploy/private/compose.env"), encode(values), { mode: 0o600 });
  await writeFile("deploy/app.env", encode(app), { mode: 0o600 });
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}\/(?:[1-9]|[12][0-9]|3[0-2])$/.test(values.SANDBOX_BRIDGE_CIDR!)) throw new Error("Invalid sandbox bridge CIDR");
  if (values.DOCKER_STORAGE_DRIVER && !/^[a-z0-9_-]+$/.test(values.DOCKER_STORAGE_DRIVER)) throw new Error("Invalid Docker storage driver");
  await writeFile("deploy/daemon.json", JSON.stringify({ bip: values.SANDBOX_BRIDGE_CIDR, ...(values.DOCKER_STORAGE_DRIVER ? {"storage-driver": values.DOCKER_STORAGE_DRIVER} : {}) })+"\n", { mode: 0o600 });
  await writeFile("deploy/sandbox.toml", `[server]\nhost = "0.0.0.0"\nport = 8080\napi_key = "${values.NODE_KEY}"\n\n[runtime]\ntype = "docker"\nexecd_image = "opensandbox/execd:v1.0.18"\n\n[docker]\nnetwork_mode = "bridge"\nhost_ip = "node"\nport_range_min = ${values.SANDBOX_PORT_MIN}\nport_range_max = ${values.SANDBOX_PORT_MAX}\n\n[storage]\nallowed_host_paths = ["/workspace"]\n`, { mode: 0o600 });
}

if (import.meta.main) {
  const file = Bun.file(process.env.STACK_ENV ?? "deploy/private/compose.env");
  const update = process.argv.includes("--update");
  if (await file.exists() && !update) throw new Error("Deployment is already configured; use scripts/stack configure after editing its env file");
  const input: Record<string, string> = update ? Object.fromEntries(
    (await file.text()).trim().split("\n").filter((line) => line && !line.startsWith("#")).map((line) => {
      const match = /^([A-Z][A-Z0-9_]*)='([^']*)'$/.exec(line);
      if (!match) throw new Error("Use KEY='value' lines in the deployment env file");
      return [match[1]!, match[2]!];
    }),
  ) : process.argv.includes("--demo") ? { COMPOSE_PROFILES: "demo" } : {};
  await configure(input);
  console.info("Private configuration written. Review deploy/private/compose.env; credentials are in deploy/app.env.");
}
