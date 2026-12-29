import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { deploymentConfig, storageConfig } from "../app/server/config";
import { ConfigurationError, runOperatorCommand } from "../app/server/operator-errors";
import { bareOrigin } from "../app/server/internal-http";

function deploymentDefaults() {
  const secret = () => crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  return {
    COMPOSE_PROJECT_NAME: "mothership", APP_BIND: "127.0.0.1",
    WEB_PORT: "5173", API_PORT: "3000", WORKBENCH_PORT: "3001", WORKBENCH_PUBLIC_PORT: "3001", POSTGRES_PORT: "15432",
    CLUSTER_PORT: "19228", NODE_PORT: "19229", TOOL_NODE_PORT: "19429", GATEWAY_PORT: "14000",
    RUSTFS_PORT: "19000", RUSTFS_CONSOLE_PORT: "19001", RUSTFS_DATA_EXTERNAL_VOLUME: "false",
    SANDBOX_BRIDGE_CIDR: "172.30.0.1/24", SANDBOX_PORT_MIN: "19230", SANDBOX_PORT_MAX: "19330",
    TOOL_SANDBOX_BRIDGE_CIDR: "172.31.0.1/24", TOOL_SANDBOX_PORT_MIN: "19430", TOOL_SANDBOX_PORT_MAX: "19530",
    WORKBENCH_REDIS_PORT: "16379", WORKBENCH_REDIS_PASSWORD: secret(),
    POSTGRES_DB: "mothership", POSTGRES_PASSWORD: secret(), BETTER_AUTH_SECRET: secret(),
    CLUSTER_KEY: secret(), CLUSTER_ENCRYPTION_KEY: secret().slice(0, 32), NODE_KEY: secret(), TOOL_NODE_KEY: secret(), FRP_TOKEN: secret(),
    CLUSTER_POOL: "default", NODE_ID: "local-node", DSH_ALLOWED_IMAGES: "", SANDBOX_CPU: "1", SANDBOX_MEMORY_MB: "1024", SANDBOX_DISK_GB: "5",
    TOOL_CLUSTER_POOL: "tool-default", TOOL_NODE_ID: "tool-local-node",
    DSH_IMAGE: "mothership-dsh:cloud-base-1", ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: secret().slice(0, 24),
    LITELLM_API_KEY: `sk-${secret()}`, LITELLM_DB_PASSWORD: secret(), LITELLM_SALT_KEY: secret(),
    RUSTFS_ROOT_ACCESS_KEY: secret().slice(0, 20), RUSTFS_ROOT_SECRET_KEY: secret().slice(0, 40),
    S3_ACCESS_KEY: secret().slice(0, 20), S3_SECRET_KEY: secret().slice(0, 40),
    S3_BUCKET: "mothership", S3_REGION: "us-east-1",
    WORKBENCH_DOMAIN: "localhost", MOTHERSHIP_INTERNAL_HTTP: "true",
    SANDBOX_VERIFIED_PERSISTENCE: "false",
    MOTHERSHIP_SKILL_ARTIFACT_DIR: "data/skills", MOTHERSHIP_MCP_RUNNER_IMAGE: "mothership-mcp-runner:1.0.0",
  };
}

const knowledgeFields = ["KNOWLEDGE_PROVIDER", "WEKNORA_URL", "WEKNORA_FRONTEND_URL", "WEKNORA_API_KEY", "WEKNORA_INSTANCE_ID",
  "WEKNORA_WORKSPACE_ID", "WEKNORA_OIDC_CLIENT_ID", "WEKNORA_OIDC_CLIENT_SECRET", "WEKNORA_MCP_ENDPOINT_ID", "WEKNORA_MCP_TOKEN"];
const pluginFields = ["COMPRESSED_BYTES", "UNPACKED_BYTES", "FILE_BYTES", "FILES"].map(suffix => "MOTHERSHIP_PLUGIN_" + suffix);
const optionalFields = new Set(["DSH_VERSION", "OPENSANDBOX_SERVER_IMAGE", ...knowledgeFields, ...pluginFields, "MOTHERSHIP_URL", "MOTHERSHIP_RESOURCE_ORIGIN",
  "MOTHERSHIP_DSH_RELEASE_ORIGIN", "MOTHERSHIP_INTERNAL_HTTP_ORIGINS", "DOCKER_STORAGE_DRIVER", "EXTERNAL_VOLUMES",
  "LITELLM_DB_EXTERNAL_VOLUME", "SKILL_ARTIFACT_EXTERNAL_VOLUME"]);

// Unknown env names can themselves contain credentials. Never echo a caller-supplied label.
function fieldLabel(key: string, defaults: ReturnType<typeof deploymentDefaults>) {
  return Object.hasOwn(defaults, key) || optionalFields.has(key) ? key : "the configuration entry";
}

/** Writes operator-owned secrets and derives host/container configuration from one input. */
export async function configure(input: Record<string, string> = {}) {
  const defaults = deploymentDefaults();
  const values: Record<string, string> = { ...defaults, ...input };
  const port = (name: string) => {
    const number = Number(values[name]);
    if (!/^\d+$/.test(values[name]!) || number < 1 || number > 65535)
      throw new ConfigurationError("CONFIG_PORT_INVALID", name);
    return number;
  };
  // The public workbench port is advertised to clients and may belong to a reverse proxy.
  port("WORKBENCH_PUBLIC_PORT");
  const workspaceStart = port("SANDBOX_PORT_MIN"), workspaceEnd = port("SANDBOX_PORT_MAX");
  const toolStart = port("TOOL_SANDBOX_PORT_MIN"), toolEnd = port("TOOL_SANDBOX_PORT_MAX");
  if (workspaceEnd - workspaceStart < 100)
    throw new ConfigurationError("CONFIG_SANDBOX_PORT_RANGE_INVALID");
  if (toolEnd - toolStart < 100)
    throw new ConfigurationError("CONFIG_TOOL_PORT_RANGE_INVALID");
  if (toolStart <= workspaceEnd && workspaceStart <= toolEnd) {
    throw new ConfigurationError("CONFIG_SANDBOX_PORT_RANGE_OVERLAP");
  }
  const publishedPorts = new Map<number, string>();
  for (const key of ["WEB_PORT", "API_PORT", "WORKBENCH_PORT", "WORKBENCH_REDIS_PORT", "POSTGRES_PORT", "CLUSTER_PORT", "NODE_PORT",
    "TOOL_NODE_PORT", "GATEWAY_PORT", "RUSTFS_PORT", "RUSTFS_CONSOLE_PORT"]) {
    const value = port(key);
    const previous = publishedPorts.get(value);
    if (previous)
      throw new ConfigurationError("CONFIG_PORT_CONFLICT", key, previous);
    if (value >= workspaceStart && value <= workspaceEnd)
      throw new ConfigurationError("CONFIG_SANDBOX_PORT_CONFLICT", key);
    if (value >= toolStart && value <= toolEnd)
      throw new ConfigurationError("CONFIG_TOOL_PORT_CONFLICT", key);
    publishedPorts.set(value, key);
  }
  for (const key of ["CLUSTER_POOL","NODE_ID","TOOL_CLUSTER_POOL","TOOL_NODE_ID"])
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(values[key]!))
      throw new ConfigurationError("CONFIG_RESOURCE_ID_INVALID", key);
  if (values.CLUSTER_POOL === values.TOOL_CLUSTER_POOL || values.NODE_ID === values.TOOL_NODE_ID)
    throw new ConfigurationError("CONFIG_CLUSTER_ID_CONFLICT");
  const volumeDefaults = { WORKBENCH_REDIS_VOLUME: `${values.COMPOSE_PROJECT_NAME}-workbench-redis`,
    POSTGRES_VOLUME: "mothership-postgres", LITELLM_DB_VOLUME: `${values.COMPOSE_PROJECT_NAME}-litellm-db`, CLUSTER_VOLUME: "mothership-cluster",
    DOCKER_VOLUME: "mothership-docker", OPENSANDBOX_VOLUME: "mothership-opensandbox", WORKSPACE_VOLUME: "mothership-workspace",
    TOOL_DOCKER_VOLUME: "mothership-tool-docker", TOOL_OPENSANDBOX_VOLUME: "mothership-tool-opensandbox", TOOL_WORKSPACE_VOLUME: "mothership-tool-workspace",
    SKILL_ARTIFACT_VOLUME: `${values.COMPOSE_PROJECT_NAME}-skills`, RUSTFS_DATA_VOLUME: `${values.COMPOSE_PROJECT_NAME || "mothership"}_rustfs` };
  const volumes = new Map<string, string>();
  for (const [key, fallback] of Object.entries(volumeDefaults)) {
    const name = values[key] || fallback;
    const previous = volumes.get(name);
    if (previous)
      throw new ConfigurationError("CONFIG_VOLUME_CONFLICT", key, previous);
    volumes.set(name, key);
  }
  if (values.RUSTFS_DATA_EXTERNAL_VOLUME !== "true" && values.RUSTFS_DATA_EXTERNAL_VOLUME !== "false") {
    throw new ConfigurationError("CONFIG_RUSTFS_EXTERNAL_VOLUME_INVALID");
  }
  if (new TextEncoder().encode(values.CLUSTER_ENCRYPTION_KEY).length !== 32)
    throw new ConfigurationError("CONFIG_CLUSTER_KEY_INVALID");
  // These values are interpolated into service URLs and TOML, so keep them URL-safe.
  for (const key of ["WORKBENCH_REDIS_PASSWORD", "POSTGRES_PASSWORD", "POSTGRES_DB", "LITELLM_DB_PASSWORD", "NODE_KEY", "TOOL_NODE_KEY"])
    if (!/^[A-Za-z0-9_-]+$/.test(values[key]!))
      throw new ConfigurationError("CONFIG_UNSAFE_CHARACTERS", key);
  if (values.LITELLM_DB_PASSWORD === values.POSTGRES_PASSWORD)
    throw new ConfigurationError("CONFIG_DATABASE_PASSWORD_REUSED");
  const rootCredentials = ["RUSTFS_ROOT_ACCESS_KEY", "RUSTFS_ROOT_SECRET_KEY"];
  for (const key of rootCredentials) {
    const value = values[key]!;
    if (!value || value.trim() !== value || /\p{Cc}/u.test(value))
      throw new ConfigurationError("CONFIG_RUSTFS_CREDENTIAL_INVALID", key);
  }
  for (const key of ["S3_ACCESS_KEY", "S3_SECRET_KEY"]) {
    const rootField = rootCredentials.find(field => values[field] === values[key]);
    if (rootField)
      throw new ConfigurationError("CONFIG_S3_CREDENTIAL_REUSED", key, rootField);
  }
  const consoleOrigin = values.MOTHERSHIP_URL ?? `http://localhost:${values.WEB_PORT}`;
  const resourceOrigin = values.MOTHERSHIP_RESOURCE_ORIGIN ?? `http://host.docker.internal:${values.API_PORT}`;
  if (values.MOTHERSHIP_INTERNAL_HTTP_ORIGINS === undefined) {
    // Preserve existing deployment addresses without implicitly trusting a new browser callback.
    const origins = new Set<string>();
    for (const [key, value] of [["MOTHERSHIP_RESOURCE_ORIGIN", resourceOrigin], ["MOTHERSHIP_DSH_RELEASE_ORIGIN", values.MOTHERSHIP_DSH_RELEASE_ORIGIN]] as const) {
      if (value && /^http:/i.test(value)) origins.add(bareOrigin(value, key).origin);
    }
    if (values.WORKBENCH_HTTP === "true" && /^http:/i.test(consoleOrigin)) {
      origins.add(bareOrigin(consoleOrigin, "MOTHERSHIP_URL").origin);
      if (values.WORKBENCH_DOMAIN && values.WORKBENCH_DOMAIN !== "localhost")
        origins.add(`http://*.${values.WORKBENCH_DOMAIN}:${values.WORKBENCH_PUBLIC_PORT}`);
    }
    values.MOTHERSHIP_INTERNAL_HTTP_ORIGINS = [...origins].join(",");
  }
  delete values.WORKBENCH_HTTP;
  const app: Record<string, string> = {
    HOST: "0.0.0.0", PORT: values.API_PORT!, WEB_PORT: values.WEB_PORT!, WEB_HOST: "127.0.0.1",
    VITE_API_TARGET: `http://127.0.0.1:${values.API_PORT}`,
    MOTHERSHIP_WORKBENCH_REDIS_URL: `redis://:${values.WORKBENCH_REDIS_PASSWORD}@127.0.0.1:${values.WORKBENCH_REDIS_PORT}`,
    DATABASE_URL: `postgres://mothership:${values.POSTGRES_PASSWORD}@127.0.0.1:${values.POSTGRES_PORT}/${values.POSTGRES_DB}`,
    BETTER_AUTH_SECRET: values.BETTER_AUTH_SECRET!, MOTHERSHIP_URL: consoleOrigin,
    CLUSTER_URL: `http://127.0.0.1:${values.CLUSTER_PORT}`, CLUSTER_KEY: values.CLUSTER_KEY!, CLUSTER_POOL: values.CLUSTER_POOL!, CLUSTER_NODE: values.NODE_ID!,
    TOOL_CLUSTER_POOL: values.TOOL_CLUSTER_POOL!, TOOL_CLUSTER_NODE: values.TOOL_NODE_ID!, DSH_IMAGE: values.DSH_IMAGE!,
    WORKBENCH_DOMAIN: values.WORKBENCH_DOMAIN!, WORKBENCH_PORT: values.WORKBENCH_PORT!, WORKBENCH_PUBLIC_PORT: values.WORKBENCH_PUBLIC_PORT!,
    MOTHERSHIP_RESOURCE_ORIGIN: resourceOrigin, MOTHERSHIP_INTERNAL_HTTP: values.MOTHERSHIP_INTERNAL_HTTP!,
    MOTHERSHIP_INTERNAL_HTTP_ORIGINS: values.MOTHERSHIP_INTERNAL_HTTP_ORIGINS,
    LITELLM_URL: `http://127.0.0.1:${values.GATEWAY_PORT}/v1/`, LITELLM_API_KEY: values.LITELLM_API_KEY!,
    MOTHERSHIP_S3_ENDPOINT: `http://127.0.0.1:${Number(values.RUSTFS_PORT)}`,
    MOTHERSHIP_S3_REGION: values.S3_REGION!, MOTHERSHIP_S3_BUCKET: values.S3_BUCKET!,
    MOTHERSHIP_S3_ACCESS_KEY: values.S3_ACCESS_KEY!, MOTHERSHIP_S3_SECRET_KEY: values.S3_SECRET_KEY!, MOTHERSHIP_S3_FORCE_PATH_STYLE: "true",
    ADMIN_EMAIL: values.ADMIN_EMAIL!, ADMIN_PASSWORD: values.ADMIN_PASSWORD!,
    SANDBOX_VERIFIED_PERSISTENCE: values.SANDBOX_VERIFIED_PERSISTENCE!, DSH_ALLOWED_IMAGES: values.DSH_ALLOWED_IMAGES!,
    SANDBOX_CPU: values.SANDBOX_CPU!, SANDBOX_MEMORY_MB: values.SANDBOX_MEMORY_MB!, SANDBOX_DISK_GB: values.SANDBOX_DISK_GB!,
    MOTHERSHIP_SKILL_ARTIFACT_DIR: values.MOTHERSHIP_SKILL_ARTIFACT_DIR!, MOTHERSHIP_MCP_RUNNER_IMAGE: values.MOTHERSHIP_MCP_RUNNER_IMAGE!,
  };
  storageConfig(app);
  if (values.MOTHERSHIP_DSH_RELEASE_ORIGIN !== undefined)
    app.MOTHERSHIP_DSH_RELEASE_ORIGIN = values.MOTHERSHIP_DSH_RELEASE_ORIGIN;
  for (const key of [...pluginFields, ...knowledgeFields]) {
    if (values[key] !== undefined) app[key] = values[key]!;
  }
  deploymentConfig(app);
  const encode = (record: Record<string, string>) => Object.entries(record).map(([key, value]) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new ConfigurationError("CONFIG_ENV_KEY_INVALID");
    if (/[\n\r\0']/.test(value))
      throw new ConfigurationError("CONFIG_ENV_VALUE_INVALID", record === app || Object.hasOwn(volumeDefaults, key) ? key : fieldLabel(key, defaults));
    return `${key}='${value}'`;
  }).join("\n") + "\n";
  await mkdir("deploy/private", { recursive: true, mode: 0o700 });
  await writeFile(resolve(process.env.STACK_ENV ?? "deploy/private/compose.env"), encode(values), { mode: 0o600 });
  await writeFile("deploy/app.env", encode(app), { mode: 0o600 });
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}\/(?:[1-9]|[12][0-9]|3[0-2])$/.test(values.SANDBOX_BRIDGE_CIDR!))
    throw new ConfigurationError("CONFIG_SANDBOX_CIDR_INVALID");
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}\/(?:[1-9]|[12][0-9]|3[0-2])$/.test(values.TOOL_SANDBOX_BRIDGE_CIDR!))
    throw new ConfigurationError("CONFIG_TOOL_CIDR_INVALID");
  if (values.DOCKER_STORAGE_DRIVER && !/^[a-z0-9_-]+$/.test(values.DOCKER_STORAGE_DRIVER))
    throw new ConfigurationError("CONFIG_STORAGE_DRIVER_INVALID");
  await writeFile("deploy/daemon.json", JSON.stringify({ bip: values.SANDBOX_BRIDGE_CIDR, ...(values.DOCKER_STORAGE_DRIVER ? {"storage-driver": values.DOCKER_STORAGE_DRIVER} : {}) })+"\n", { mode: 0o600 });
  await writeFile("deploy/sandbox.toml", `[server]\nhost = "0.0.0.0"\nport = 8080\napi_key = "${values.NODE_KEY}"\n\n[runtime]\ntype = "docker"\nexecd_image = "opensandbox/execd:v1.0.18"\n\n[docker]\nnetwork_mode = "mothership-sandboxes"\nhost_ip = "sandbox-node"\nport_range_min = ${values.SANDBOX_PORT_MIN}\nport_range_max = ${values.SANDBOX_PORT_MAX}\n\n[storage]\nallowed_host_paths = ["/workspace"]\n`, { mode: 0o600 });
  await writeFile("deploy/private/tool-daemon.json", JSON.stringify({ bip: values.TOOL_SANDBOX_BRIDGE_CIDR, ...(values.DOCKER_STORAGE_DRIVER ? {"storage-driver": values.DOCKER_STORAGE_DRIVER} : {}) })+"\n", { mode: 0o600 });
  await writeFile("deploy/private/tool-sandbox.toml", `[server]\nhost = "0.0.0.0"\nport = 8080\napi_key = "${values.TOOL_NODE_KEY}"\n\n[runtime]\ntype = "docker"\nexecd_image = "opensandbox/execd:v1.0.18"\n\n[docker]\nnetwork_mode = "mothership-sandboxes"\nhost_ip = "tool-sandbox-node"\nport_range_min = ${values.TOOL_SANDBOX_PORT_MIN}\nport_range_max = ${values.TOOL_SANDBOX_PORT_MAX}\n\n[storage]\nallowed_host_paths = ["/workspace"]\n`, { mode: 0o600 });
}

// Only this entry point supplies the container's diagnostic channel. Docker's own stderr is untrusted.
if (import.meta.main) await runOperatorCommand("CONFIG_READ", async stage => {
  if (process.argv.slice(2).some((argument) => argument !== "--update"))
    throw new ConfigurationError("CONFIG_ARGUMENTS_INVALID");
  const file = Bun.file(process.env.STACK_ENV ?? "deploy/private/compose.env");
  const update = process.argv.includes("--update");
  if (await file.exists() && !update)
    throw new ConfigurationError("CONFIG_ALREADY_EXISTS");
  const input: Record<string, string> = update ? Object.fromEntries(
    (await file.text()).trim().split("\n").filter((line) => line && !line.startsWith("#")).map((line) => {
      const match = /^([A-Z][A-Z0-9_]*)='([^']*)'$/.exec(line);
      if (!match) {
        const field = /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
        throw new ConfigurationError("CONFIG_ENV_LINE_INVALID", field ? fieldLabel(field, deploymentDefaults()) : "the configuration entry");
      }
      return [match[1]!, match[2]!];
    }),
  ) : process.env.DSH_VERSION ? { DSH_VERSION: process.env.DSH_VERSION } : {};
  stage("CONFIG_WRITE");
  await configure(input);
  console.info("Private configuration written. Review deploy/private/compose.env; credentials are in deploy/app.env.");
}, process.env.MOTHERSHIP_CONFIG_REPORT === "container" ? message => console.log("MS_CONFIG " + message) : console.error);
