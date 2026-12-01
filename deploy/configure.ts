import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/** Writes operator-owned secrets and derives host/container configuration from one input. */
export async function configure(input: Record<string, string> = {}) {
  const secret = () => crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  const values: Record<string, string> = {
    COMPOSE_PROJECT_NAME: "mothership", APP_BIND: "127.0.0.1",
    WEB_PORT: "5173", API_PORT: "3000", WORKBENCH_PORT: "3001", WORKBENCH_PUBLIC_PORT: "3001", POSTGRES_PORT: "15432",
    CLUSTER_PORT: "19228", NODE_PORT: "19229", TOOL_NODE_PORT: "19429", GATEWAY_PORT: "14000",
    SANDBOX_BRIDGE_CIDR: "172.30.0.1/24", SANDBOX_PORT_MIN: "19230", SANDBOX_PORT_MAX: "19330",
    TOOL_SANDBOX_BRIDGE_CIDR: "172.31.0.1/24", TOOL_SANDBOX_PORT_MIN: "19430", TOOL_SANDBOX_PORT_MAX: "19530",
    POSTGRES_DB: "mothership", POSTGRES_PASSWORD: secret(), BETTER_AUTH_SECRET: secret(),
    CLUSTER_KEY: secret(), CLUSTER_ENCRYPTION_KEY: secret().slice(0, 32), NODE_KEY: secret(), TOOL_NODE_KEY: secret(), FRP_TOKEN: secret(),
    CLUSTER_POOL: "default", NODE_ID: "local-node", DSH_ALLOWED_IMAGES: "", SANDBOX_CPU: "1", SANDBOX_MEMORY_MB: "1024", SANDBOX_DISK_GB: "5",
    TOOL_CLUSTER_POOL: "tool-default", TOOL_NODE_ID: "tool-local-node",
    DSH_IMAGE: "mothership-dsh:0.1.0", ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: secret().slice(0, 24),
    LITELLM_API_KEY: `sk-${secret()}`, LITELLM_DB_PASSWORD: secret(), LITELLM_SALT_KEY: secret(),
    WORKBENCH_DOMAIN: "localhost", WORKBENCH_HTTP: "true", MOTHERSHIP_INTERNAL_HTTP: "true",
    SANDBOX_VERIFIED_PERSISTENCE: "false",
    MOTHERSHIP_SKILL_ARTIFACT_DIR: "data/skills", MOTHERSHIP_MCP_RUNNER_IMAGE: "mothership-mcp-runner:1.0.0",
    ...input,
  };
  const port = (name: string) => {
    if (!/^\d+$/.test(values[name]!) || Number(values[name]) < 1 || Number(values[name]) > 65535)
      throw new Error(`${name} must be a TCP port`);
    return values[name];
  };
  for (const key of ["WEB_PORT", "API_PORT", "WORKBENCH_PORT", "WORKBENCH_PUBLIC_PORT", "POSTGRES_PORT", "CLUSTER_PORT", "NODE_PORT", "TOOL_NODE_PORT", "GATEWAY_PORT", "SANDBOX_PORT_MIN", "SANDBOX_PORT_MAX", "TOOL_SANDBOX_PORT_MIN", "TOOL_SANDBOX_PORT_MAX"]) port(key);
  if (Number(values.SANDBOX_PORT_MAX) - Number(values.SANDBOX_PORT_MIN) < 100) throw new Error("OpenSandbox needs a range of at least 100 ports");
  if (Number(values.TOOL_SANDBOX_PORT_MAX) - Number(values.TOOL_SANDBOX_PORT_MIN) < 100) throw new Error("Tool OpenSandbox needs a range of at least 100 ports");
  for (const key of ["CLUSTER_POOL","NODE_ID","TOOL_CLUSTER_POOL","TOOL_NODE_ID"])
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(values[key]!)) throw new Error("Invalid resource identifier: " + key);
  if (values.CLUSTER_POOL === values.TOOL_CLUSTER_POOL || values.NODE_ID === values.TOOL_NODE_ID) throw new Error("Workspace and tool builtin identities must be distinct");
  const toolStart = Number(values.TOOL_SANDBOX_PORT_MIN), toolEnd = Number(values.TOOL_SANDBOX_PORT_MAX), toolPort = Number(values.TOOL_NODE_PORT);
  const existingPorts = ["WEB_PORT","API_PORT","WORKBENCH_PORT","POSTGRES_PORT","CLUSTER_PORT","NODE_PORT","GATEWAY_PORT"].map(key => Number(values[key]));
  const workspaceStart = Number(values.SANDBOX_PORT_MIN), workspaceEnd = Number(values.SANDBOX_PORT_MAX);
  if ((toolStart <= workspaceEnd && workspaceStart <= toolEnd) || (toolPort >= workspaceStart && toolPort <= workspaceEnd) ||
    existingPorts.some(value => value === toolPort || (value >= toolStart && value <= toolEnd)) || (toolPort >= toolStart && toolPort <= toolEnd))
    throw new Error("Workspace and tool node ports must not overlap");
  const volumeDefaults = { POSTGRES_VOLUME: "mothership-postgres", LITELLM_DB_VOLUME: `${values.COMPOSE_PROJECT_NAME}-litellm-db`, CLUSTER_VOLUME: "mothership-cluster",
    DOCKER_VOLUME: "mothership-docker", OPENSANDBOX_VOLUME: "mothership-opensandbox", WORKSPACE_VOLUME: "mothership-workspace",
    TOOL_DOCKER_VOLUME: "mothership-tool-docker", TOOL_OPENSANDBOX_VOLUME: "mothership-tool-opensandbox", TOOL_WORKSPACE_VOLUME: "mothership-tool-workspace",
    SKILL_ARTIFACT_VOLUME: `${values.COMPOSE_PROJECT_NAME}-skills` };
  const volumeNames = Object.entries(volumeDefaults).map(([key, fallback]) => values[key] || fallback);
  if (new Set(volumeNames).size !== volumeNames.length) throw new Error("Resource data volumes must have distinct names");
  if (new TextEncoder().encode(values.CLUSTER_ENCRYPTION_KEY).length !== 32) throw new Error("Cluster encryption key must be 32 bytes");
  // These values are interpolated into PostgreSQL URLs and TOML, so keep them URL-safe.
  for (const key of ["POSTGRES_PASSWORD", "POSTGRES_DB", "LITELLM_DB_PASSWORD", "NODE_KEY", "TOOL_NODE_KEY"])
    if (!/^[A-Za-z0-9_-]+$/.test(values[key]!)) throw new Error(`${key} must contain only letters, numbers, _ and -`);
  if (values.LITELLM_DB_PASSWORD === values.POSTGRES_PASSWORD) throw new Error("LiteLLM and application database passwords must be different");
  const consoleOrigin = values.MOTHERSHIP_URL ?? `http://localhost:${values.WEB_PORT}`;
  const resourceOrigin = values.MOTHERSHIP_RESOURCE_ORIGIN ?? `http://host.docker.internal:${values.API_PORT}`;
  const app: Record<string, string> = {
    HOST: "0.0.0.0", PORT: values.API_PORT!, WEB_PORT: values.WEB_PORT!, WEB_HOST: "127.0.0.1",
    VITE_API_TARGET: `http://127.0.0.1:${values.API_PORT}`,
    DATABASE_URL: `postgres://mothership:${values.POSTGRES_PASSWORD}@127.0.0.1:${values.POSTGRES_PORT}/${values.POSTGRES_DB}`,
    BETTER_AUTH_SECRET: values.BETTER_AUTH_SECRET!, MOTHERSHIP_URL: consoleOrigin,
    CLUSTER_URL: `http://127.0.0.1:${values.CLUSTER_PORT}`, CLUSTER_KEY: values.CLUSTER_KEY!, CLUSTER_POOL: values.CLUSTER_POOL!, CLUSTER_NODE: values.NODE_ID!,
    TOOL_CLUSTER_POOL: values.TOOL_CLUSTER_POOL!, TOOL_CLUSTER_NODE: values.TOOL_NODE_ID!, DSH_IMAGE: values.DSH_IMAGE!,
    WORKBENCH_DOMAIN: values.WORKBENCH_DOMAIN!, WORKBENCH_PORT: values.WORKBENCH_PORT!, WORKBENCH_PUBLIC_PORT: values.WORKBENCH_PUBLIC_PORT!, WORKBENCH_HTTP: values.WORKBENCH_HTTP!,
    MOTHERSHIP_RESOURCE_ORIGIN: resourceOrigin, MOTHERSHIP_INTERNAL_HTTP: values.MOTHERSHIP_INTERNAL_HTTP!,
    LITELLM_URL: `http://127.0.0.1:${values.GATEWAY_PORT}/v1/`, LITELLM_API_KEY: values.LITELLM_API_KEY!, LITELLM_MODELS: values.LITELLM_MODELS ?? "",
    ADMIN_EMAIL: values.ADMIN_EMAIL!, ADMIN_PASSWORD: values.ADMIN_PASSWORD!,
    SANDBOX_VERIFIED_PERSISTENCE: values.SANDBOX_VERIFIED_PERSISTENCE!, DSH_ALLOWED_IMAGES: values.DSH_ALLOWED_IMAGES!,
    SANDBOX_CPU: values.SANDBOX_CPU!, SANDBOX_MEMORY_MB: values.SANDBOX_MEMORY_MB!, SANDBOX_DISK_GB: values.SANDBOX_DISK_GB!,
    MOTHERSHIP_SKILL_ARTIFACT_DIR: values.MOTHERSHIP_SKILL_ARTIFACT_DIR!, MOTHERSHIP_MCP_RUNNER_IMAGE: values.MOTHERSHIP_MCP_RUNNER_IMAGE!,
  };
  // The knowledge engine is operated independently; never add it to the required Compose services.
  for (const key of ["KNOWLEDGE_PROVIDER", "WEKNORA_URL", "WEKNORA_FRONTEND_URL", "WEKNORA_API_KEY", "WEKNORA_INSTANCE_ID",
    "WEKNORA_WORKSPACE_ID", "WEKNORA_OIDC_CLIENT_ID", "WEKNORA_OIDC_CLIENT_SECRET", "WEKNORA_MCP_ENDPOINT_ID", "WEKNORA_MCP_TOKEN"]) {
    if (values[key] !== undefined) app[key] = values[key]!;
  }
  const encode = (record: Record<string, string>) => Object.entries(record).map(([key, value]) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || /[\n\r\0']/.test(value)) throw new Error(`Unsupported characters in ${key}`);
    return `${key}='${value}'`;
  }).join("\n") + "\n";
  await mkdir("deploy/private", { recursive: true, mode: 0o700 });
  await writeFile(resolve(process.env.STACK_ENV ?? "deploy/private/compose.env"), encode(values), { mode: 0o600 });
  await writeFile("deploy/app.env", encode(app), { mode: 0o600 });
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}\/(?:[1-9]|[12][0-9]|3[0-2])$/.test(values.SANDBOX_BRIDGE_CIDR!)) throw new Error("Invalid sandbox bridge CIDR");
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}\/(?:[1-9]|[12][0-9]|3[0-2])$/.test(values.TOOL_SANDBOX_BRIDGE_CIDR!)) throw new Error("Invalid tool sandbox bridge CIDR");
  if (values.DOCKER_STORAGE_DRIVER && !/^[a-z0-9_-]+$/.test(values.DOCKER_STORAGE_DRIVER)) throw new Error("Invalid Docker storage driver");
  await writeFile("deploy/daemon.json", JSON.stringify({ bip: values.SANDBOX_BRIDGE_CIDR, ...(values.DOCKER_STORAGE_DRIVER ? {"storage-driver": values.DOCKER_STORAGE_DRIVER} : {}) })+"\n", { mode: 0o600 });
  await writeFile("deploy/sandbox.toml", `[server]\nhost = "0.0.0.0"\nport = 8080\napi_key = "${values.NODE_KEY}"\n\n[runtime]\ntype = "docker"\nexecd_image = "opensandbox/execd:v1.0.18"\n\n[docker]\nnetwork_mode = "mothership-sandboxes"\nhost_ip = "sandbox-node"\nport_range_min = ${values.SANDBOX_PORT_MIN}\nport_range_max = ${values.SANDBOX_PORT_MAX}\n\n[storage]\nallowed_host_paths = ["/workspace"]\n`, { mode: 0o600 });
  await writeFile("deploy/private/tool-daemon.json", JSON.stringify({ bip: values.TOOL_SANDBOX_BRIDGE_CIDR, ...(values.DOCKER_STORAGE_DRIVER ? {"storage-driver": values.DOCKER_STORAGE_DRIVER} : {}) })+"\n", { mode: 0o600 });
  await writeFile("deploy/private/tool-sandbox.toml", `[server]\nhost = "0.0.0.0"\nport = 8080\napi_key = "${values.TOOL_NODE_KEY}"\n\n[runtime]\ntype = "docker"\nexecd_image = "opensandbox/execd:v1.0.18"\n\n[docker]\nnetwork_mode = "mothership-sandboxes"\nhost_ip = "tool-sandbox-node"\nport_range_min = ${values.TOOL_SANDBOX_PORT_MIN}\nport_range_max = ${values.TOOL_SANDBOX_PORT_MAX}\n\n[storage]\nallowed_host_paths = ["/workspace"]\n`, { mode: 0o600 });
}

if (import.meta.main) {
  if (process.argv.slice(2).some((argument) => argument !== "--update")) throw new Error("Usage: bun deploy/configure.ts [--update]");
  const file = Bun.file(process.env.STACK_ENV ?? "deploy/private/compose.env");
  const update = process.argv.includes("--update");
  if (await file.exists() && !update) throw new Error("Deployment is already configured; use scripts/stack configure after editing its env file");
  const input: Record<string, string> = update ? Object.fromEntries(
    (await file.text()).trim().split("\n").filter((line) => line && !line.startsWith("#")).map((line) => {
      const match = /^([A-Z][A-Z0-9_]*)='([^']*)'$/.exec(line);
      if (!match) throw new Error("Use KEY='value' lines in the deployment env file");
      return [match[1]!, match[2]!];
    }),
  ) : {};
  await configure(input);
  console.info("Private configuration written. Review deploy/private/compose.env; credentials are in deploy/app.env.");
}
