import type { authorizationErrorCodes } from "@mothership/authorization";

// Deployment configuration also runs before workspace dependencies are installed.
// Only pass reviewed field names here, never configuration values or exception text.
const configurationDiagnostics = {
  CONFIG_S3_INCOMPLETE: "MOTHERSHIP_S3_ENDPOINT, MOTHERSHIP_S3_ACCESS_KEY and MOTHERSHIP_S3_SECRET_KEY must be configured together",
  CONFIG_S3_ENDPOINT_INVALID: "Invalid MOTHERSHIP_S3_ENDPOINT. Use HTTP(S) without credentials, query or fragment.",
  CONFIG_S3_CREDENTIAL_INVALID: (field: string) => `Remove surrounding whitespace and control characters from ${field}.`,
  CONFIG_S3_BUCKET_INVALID: "Set MOTHERSHIP_S3_BUCKET to 3-63 lowercase letters, digits, dots or hyphens. Each dot-separated label must start and end with a letter or digit. Avoid IPv4-style names.",
  CONFIG_S3_REGION_INVALID: "Use lowercase letters, digits and hyphen separators for MOTHERSHIP_S3_REGION.",
  CONFIG_S3_PATH_STYLE_INVALID: "Set MOTHERSHIP_S3_FORCE_PATH_STYLE to true or false.",
  CONFIG_SKILL_ARTIFACT_DIR_INVALID: "Set MOTHERSHIP_SKILL_ARTIFACT_DIR to a valid nonempty directory path.",
  CONFIG_MCP_RUNNER_IMAGE_INVALID: "Set MOTHERSHIP_MCP_RUNNER_IMAGE to a valid image reference without a URL scheme.",
  CONFIG_SANDBOX_LIMIT_INVALID: (key: string) => `${key} must be positive`,
  CONFIG_CLOUD_WORKSPACE_INCOMPLETE: "Cloud workspaces require WORKBENCH_DOMAIN and MOTHERSHIP_DSH_RELEASE_DIR. Run ./scripts/stack build-dsh-release first.",
  CONFIG_CLUSTER_INCOMPLETE: "CLUSTER_URL, CLUSTER_KEY, CLUSTER_POOL and DSH_IMAGE must be configured together",
  CONFIG_CLUSTER_URL_INVALID: "Set CLUSTER_URL to an HTTP(S) URL without credentials.",
  CONFIG_DSH_IMAGE_INVALID: "Check image references in DSH_IMAGE and DSH_ALLOWED_IMAGES.",
  CONFIG_CLUSTER_RESOURCE_ID_INVALID: "Use 1-120 letters, digits, dots, underscores or hyphens for pool and node IDs. Start with a letter or digit.",
  CONFIG_CLUSTER_ID_CONFLICT: "Workspace and tool builtin identities must be distinct",
  CONFIG_LITELLM_INCOMPLETE: "Set LITELLM_URL and LITELLM_API_KEY together.",
  CONFIG_LITELLM_URL_INVALID: "Set LITELLM_URL to an HTTP(S) URL without credentials, query or fragment.",
  CONFIG_KNOWLEDGE_PROVIDER_INVALID: "Set KNOWLEDGE_PROVIDER to weknora or disabled.",
  CONFIG_WEKNORA_INCOMPLETE: "WEKNORA_URL, WEKNORA_API_KEY and WEKNORA_FRONTEND_URL must be configured together",
  CONFIG_WEKNORA_API_KEY_INVALID: "Set WEKNORA_API_KEY to a nonblank, single-line value without null bytes.",
  CONFIG_WEKNORA_INSTANCE_ID_INVALID: "Use 1-64 letters, digits, underscores or hyphens for WEKNORA_INSTANCE_ID. Start with a letter or digit.",
  CONFIG_WEKNORA_WORKSPACE_ID_INVALID: "Set WEKNORA_WORKSPACE_ID to a positive integer.",
  CONFIG_WEKNORA_MCP_INCOMPLETE: "Set WEKNORA_MCP_ENDPOINT_ID and WEKNORA_MCP_TOKEN together, or leave both unset.",
  CONFIG_WEKNORA_MCP_INVALID: (field: "WEKNORA_MCP_ENDPOINT_ID" | "WEKNORA_MCP_TOKEN") =>
    field === "WEKNORA_MCP_ENDPOINT_ID"
      ? "Use 1-160 letters, digits, underscores or hyphens for WEKNORA_MCP_ENDPOINT_ID."
      : "Set WEKNORA_MCP_TOKEN to a single-line value of at least 16 characters without null bytes.",
  CONFIG_WEKNORA_HOST_MISMATCH: "WEKNORA_FRONTEND_URL must share the MOTHERSHIP_URL hostname for protected console access",
  CONFIG_WEKNORA_PROTOCOL_MISMATCH: "WEKNORA_FRONTEND_URL must share the MOTHERSHIP_URL protocol",
  CONFIG_WEKNORA_OIDC_INVALID: "Set both WEKNORA_OIDC_CLIENT_ID and WEKNORA_OIDC_CLIENT_SECRET to nonempty single-line values.",
  CONFIG_HTTP_RULE_INVALID: "Check HTTP rules in MOTHERSHIP_INTERNAL_HTTP_ORIGINS. Wildcards may replace only the first subdomain or the entire port.",
  CONFIG_ORIGIN_INVALID: (field: string) => `Use only the HTTP(S) scheme, host and optional port for ${field}.`,
  CONFIG_HTTP_DENIED: (field: string) => `Use HTTPS for ${field}. Internal HTTP requires MOTHERSHIP_INTERNAL_HTTP=true and a matching MOTHERSHIP_INTERNAL_HTTP_ORIGINS rule.`,
  CONFIG_WORKBENCH_DOMAIN_INVALID: "Set WORKBENCH_DOMAIN to a valid domain name, excluding IP addresses.",
  CONFIG_WORKBENCH_HTTP_DENIED: "Use HTTPS. HTTP for WORKBENCH_DOMAIN requires MOTHERSHIP_INTERNAL_HTTP=true and a matching wildcard in MOTHERSHIP_INTERNAL_HTTP_ORIGINS.",
  CONFIG_WORKBENCH_PORT_INVALID: "Set WORKBENCH_PUBLIC_PORT to an integer between 1 and 65535.",
  CONFIG_PORT_INVALID: (name: string) => `Set ${name} to a TCP port between 1 and 65535.`,
  CONFIG_SANDBOX_PORT_RANGE_INVALID: "Set SANDBOX_PORT_MAX at least 100 above SANDBOX_PORT_MIN.",
  CONFIG_TOOL_PORT_RANGE_INVALID: "Set TOOL_SANDBOX_PORT_MAX at least 100 above TOOL_SANDBOX_PORT_MIN.",
  CONFIG_SANDBOX_PORT_RANGE_OVERLAP: "SANDBOX_PORT_MIN/MAX and TOOL_SANDBOX_PORT_MIN/MAX must not overlap",
  CONFIG_PORT_CONFLICT: (key: string, previous: string) => `${key} conflicts with ${previous}. Use distinct ports.`,
  CONFIG_SANDBOX_PORT_CONFLICT: (key: string) => `${key} conflicts with SANDBOX_PORT_MIN/MAX`,
  CONFIG_TOOL_PORT_CONFLICT: (key: string) => `${key} conflicts with TOOL_SANDBOX_PORT_MIN/MAX`,
  CONFIG_RESOURCE_ID_INVALID: (key: string) => `Use 1-120 letters, digits, dots, underscores or hyphens for ${key}. Start with a letter or digit.`,
  CONFIG_VOLUME_CONFLICT: (key: string, previous: string) => `Resource data volume ${key} conflicts with ${previous}`,
  CONFIG_RUSTFS_EXTERNAL_VOLUME_INVALID: "Set RUSTFS_DATA_EXTERNAL_VOLUME to true or false.",
  CONFIG_CLUSTER_KEY_INVALID: "CLUSTER_ENCRYPTION_KEY must contain exactly 32 bytes.",
  CONFIG_UNSAFE_CHARACTERS: (key: string) => `${key} must contain only letters, numbers, _ and -`,
  CONFIG_DATABASE_PASSWORD_REUSED: "LiteLLM and application database passwords must be different",
  CONFIG_RUSTFS_CREDENTIAL_INVALID: (key: string) => `Set ${key} to a nonempty value without surrounding whitespace or control characters.`,
  CONFIG_S3_CREDENTIAL_REUSED: (key: string, rootField: string) => `${key} must differ from ${rootField}`,
  CONFIG_ENV_KEY_INVALID: "Start the configuration key with an uppercase letter and use only uppercase letters, digits and underscores.",
  CONFIG_ENV_VALUE_INVALID: (field: string) => `Use a single-line value for ${field} without single quotes or null bytes.`,
  CONFIG_SANDBOX_CIDR_INVALID: "Set SANDBOX_BRIDGE_CIDR to an IPv4 CIDR block.",
  CONFIG_TOOL_CIDR_INVALID: "Set TOOL_SANDBOX_BRIDGE_CIDR to an IPv4 CIDR block.",
  CONFIG_STORAGE_DRIVER_INVALID: "Use lowercase letters, digits, underscores or hyphens for DOCKER_STORAGE_DRIVER.",
  CONFIG_ARGUMENTS_INVALID: "Usage: bun deploy/configure.ts [--update]",
  CONFIG_ALREADY_EXISTS: "Deployment is already configured. Edit the deployment env file and run scripts/stack configure.",
  CONFIG_ENV_LINE_INVALID: (field: string) => `Use KEY='value' lines in the deployment env file. Check ${field}.`,
  CONFIG_DATABASE_URL_REQUIRED: "Set DATABASE_URL before running migrations.",
  CONFIG_EXTENSION_RESTORE_OFFLINE_REQUIRED: "Stop all writers and use --offline only on a verified recovery copy of PostgreSQL and object storage.",
  CONFIG_API_PORT_INVALID: "Set PORT to an integer between 1 and 65535.",
  CONFIG_SERVER_INCOMPLETE: "Set DATABASE_URL, BETTER_AUTH_SECRET and MOTHERSHIP_URL.",
  CONFIG_ADMIN_INCOMPLETE: "Set DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL, ADMIN_EMAIL and ADMIN_PASSWORD.",
} as const;

type ConfigurationCode = keyof typeof configurationDiagnostics;
type Fields<C extends ConfigurationCode> = typeof configurationDiagnostics[C] extends (...args: infer A) => string ? A : [];

export class ConfigurationError<C extends ConfigurationCode = ConfigurationCode> extends Error {
  constructor(readonly code: C, ...fields: Fields<C>) {
    const diagnostic = configurationDiagnostics[code] as string | ((...args: Fields<C>) => string);
    super(typeof diagnostic === "string" ? diagnostic : diagnostic(...fields));
  }
}

const failures = {
  CONFIG_READ: "Cannot read deployment settings. Check STACK_ENV and read permissions, or run scripts/stack init first.",
  CONFIG_WRITE: "Cannot generate deployment settings. Check STACK_ENV, write permissions, free space and any files already generated.",
  DATABASE_OPEN: "Cannot open the database. Check the format and connection settings in DATABASE_URL.",
  DATABASE_CONNECT: "Cannot reach PostgreSQL. Check DATABASE_URL, network access and database availability.",
  DATABASE_AUTH: "PostgreSQL authentication failed. Check DATABASE_URL credentials and database access rules.",
  DATABASE_MISSING: "Database does not exist. Check the database name in DATABASE_URL.",
  DATABASE_PERMISSION: "Insufficient database privileges. Check access to the target database and schema.",
  DATABASE_SCHEMA: "A database table or column is missing. Verify the target database and migration version.",
  DATABASE_CLOSE: "Cannot close the database connection. Check the operation result before retrying.",
  MIGRATION_BLOCKED: "Migration 0003_workspace_preferences stopped because existing resource preferences cannot be assigned to individual workspaces. Data was preserved. See docs/operations/deployment.md.",
  MIGRATION: "Migration failed. Check migration files, database version and privileges. Verify migration history before retrying.",
  EXTENSION_FILE_RESTORE_FAILED: "Extension file conversion failed. Keep both versions stopped. Check pending cleanup, migration 0011, database locks and object storage, then retry on the recovery copy.",
  AUTHORIZATION_SYNC: "Authorization sync failed. Check role configuration and migration status.",
  ACCOUNT_BOOTSTRAP_CONFLICT: "ADMIN_EMAIL already belongs to a non-administrator account. Check the existing account or use a different email.",
  ADMIN_BOOTSTRAP: "Admin setup failed. Check ADMIN_EMAIL, password requirements and whether an existing account is an administrator.",
  SERVER_START: "Startup failed. Check database migrations, workbench releases and module settings.",
  API_LISTEN: "Cannot start the API listener. Check HOST, PORT, port availability and bind permissions.",
  WORKBENCH_LISTEN: "Cannot start the workbench listener. Check HOST, WORKBENCH_PORT, port availability and bind permissions.",
} as const;
type Stage = keyof typeof failures;

// Stack configuration can run before dependencies are installed, so only import the code list as a type.
const authorizationFailures = {
  AUTHORIZATION_CONFIG_INVALID: "Invalid authorization configuration. Check the YAML syntax, role list and fields.",
  AUTHORIZATION_ROLE_INVALID: "Invalid or duplicate role. Check role keys, names and scopes.",
  AUTHORIZATION_SCOPE_INVALID: "Invalid grant scope. Check role and action scopes.",
  AUTHORIZATION_ACTION_INVALID: "Unknown or forbidden action. Check the permission catalog and grant scope.",
  AUTHORIZATION_ACTION_DUPLICATE: "Duplicate action. Check for overlapping wildcards and explicit grants.",
  AUTHORIZATION_ROLE_IN_USE: "Role is in use. Resolve assignments and pending invitations before changing or removing it.",
  AUTHORIZATION_ROLE_REQUIRED: "Required role missing. Check the default roles and their scopes.",
  AUTHORIZATION_ROLE_UNKNOWN: "Role not found in this scope. Check role settings and synchronize permissions.",
} as const satisfies Record<typeof authorizationErrorCodes[number], string>;
const diagnostics = { ...failures, ...authorizationFailures };

// Drizzle wraps PostgreSQL errors. Read only known signals, never SQL, paths, server detail or stack.
function classify(stage: Stage, error: unknown): keyof typeof diagnostics {
  if (!["DATABASE_OPEN", "MIGRATION", "EXTENSION_FILE_RESTORE_FAILED", "AUTHORIZATION_SYNC", "ADMIN_BOOTSTRAP", "SERVER_START"].includes(stage)) return stage;
  for (let depth = 0; depth < 4 && error instanceof Error; depth++, error = error.cause) {
    const code = "code" in error ? error.code : undefined;
    if ((stage === "AUTHORIZATION_SYNC" || stage === "SERVER_START" || stage === "ADMIN_BOOTSTRAP") &&
        typeof code === "string" && Object.hasOwn(authorizationFailures, code)) return code as keyof typeof authorizationFailures;
    switch (code) {
      case "28P01": case "28000": return "DATABASE_AUTH";
      case "3D000": return "DATABASE_MISSING";
      case "42501": return "DATABASE_PERMISSION";
      case "42P01": case "42703": return "DATABASE_SCHEMA";
      case "ACCOUNT_BOOTSTRAP_CONFLICT": return stage === "ADMIN_BOOTSTRAP" ? code : stage;
      case "ECONNREFUSED": case "ENOTFOUND": case "EAI_AGAIN": case "ETIMEDOUT":
      case "ECONNRESET": case "CONNECTION_CLOSED": case "CONNECT_TIMEOUT": case "57P03":
        return "DATABASE_CONNECT";
    }
  }
  return stage;
}

/** Format only internal configuration errors or a safe stage summary at the process boundary. */
export function operatorMessage(stage: Stage, error: unknown) {
  if (error instanceof ConfigurationError) return "[" + error.code + "] " + error.message;
  const code = classify(stage, error);
  return "[" + code + "] " + diagnostics[code];
}

/** Commands own cleanup. A rejected command prints one diagnostic and keeps the original failure status. */
export async function runOperatorCommand(stage: Stage, run: (setStage: (next: Stage) => void) => Promise<void>,
  report: (message: string) => void = console.error) {
  try {
    await run(next => { stage = next; });
  } catch (error) {
    report(operatorMessage(stage, error));
    process.exitCode = 1;
  }
}
