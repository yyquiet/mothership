import type { authorizationErrorCodes } from "@mothership/authorization";

// Keep the CLI independent of the browser runtime. Locale-less automation historically uses English.
type Environment = Record<string, string | undefined>;
function english(env: Environment) {
  return /^en(?:$|[-_.@])/i.test(env.LC_ALL || env.LC_MESSAGES || env.LANG || "en");
}

/** Only use reviewed text and literal configuration field names here, never values or exception messages. */
export class ConfigurationError extends Error {
  constructor(readonly zh: string, readonly en: string) {
    // Programmatic callers keep a stable diagnostic regardless of the operator's locale.
    super(en);
  }
}

const failures = {
  CONFIG_READ: ["无法读取部署配置。请先运行 scripts/stack init 并检查 STACK_ENV 和读取权限。", "Cannot read deployment settings. Check STACK_ENV and read permissions, or run scripts/stack init first."],
  CONFIG_WRITE: ["生成部署配置失败。请检查 STACK_ENV、目录写入权限和可用空间，核对已生成的文件。", "Cannot generate deployment settings. Check STACK_ENV, write permissions, free space and any files already generated."],
  DATABASE_OPEN: ["无法打开数据库。请检查 DATABASE_URL 的格式和连接设置。", "Cannot open the database. Check the format and connection settings in DATABASE_URL."],
  DATABASE_CONNECT: ["无法连接 PostgreSQL。请检查 DATABASE_URL、网络和数据库服务状态。", "Cannot reach PostgreSQL. Check DATABASE_URL, network access and database availability."],
  DATABASE_AUTH: ["PostgreSQL 认证失败。请核对 DATABASE_URL 凭据和数据库访问策略。", "PostgreSQL authentication failed. Check DATABASE_URL credentials and database access rules."],
  DATABASE_MISSING: ["目标数据库不存在。请核对 DATABASE_URL 中的数据库名。", "Database does not exist. Check the database name in DATABASE_URL."],
  DATABASE_PERMISSION: ["数据库权限不足。请检查当前账号对目标数据库和架构的权限。", "Insufficient database privileges. Check access to the target database and schema."],
  DATABASE_SCHEMA: ["数据库表或列缺失。请确认目标库和迁移版本。", "A database table or column is missing. Verify the target database and migration version."],
  DATABASE_CLOSE: ["关闭数据库连接失败。请先核对操作结果。", "Cannot close the database connection. Check the operation result before retrying."],
  MIGRATION_BLOCKED: ["数据库迁移保护检查未通过。请核对现有数据和升级前提，保留备份。", "A migration safeguard stopped the upgrade. Check existing data and upgrade prerequisites. Keep your backup."],
  MIGRATION: ["迁移失败。请核对迁移文件、数据库版本和权限，重试前确认迁移记录。", "Migration failed. Check migration files, database version and privileges. Verify migration history before retrying."],
  AUTHORIZATION_SYNC: ["同步权限失败。请核对角色配置和数据库迁移状态。", "Authorization sync failed. Check role configuration and migration status."],
  ADMIN_BOOTSTRAP: ["初始化管理员失败。请核对 ADMIN_EMAIL、密码要求和已有账号的管理员身份。", "Admin setup failed. Check ADMIN_EMAIL, password requirements and whether an existing account is an administrator."],
  SERVER_START: ["服务启动失败。请核对数据库迁移、工作台运行包及模块配置。", "Startup failed. Check database migrations, workbench releases and module settings."],
  API_LISTEN: ["控制层监听失败。请检查 HOST、PORT、端口占用和绑定权限。", "Cannot start the API listener. Check HOST, PORT, port availability and bind permissions."],
  WORKBENCH_LISTEN: ["工作台监听失败。请检查 HOST、WORKBENCH_PORT、端口占用和绑定权限。", "Cannot start the workbench listener. Check HOST, WORKBENCH_PORT, port availability and bind permissions."],
} as const;
type Stage = keyof typeof failures;

// Stack configuration can run before dependencies are installed, so only import the code list as a type.
const authorizationFailures = {
  AUTHORIZATION_CONFIG_INVALID: ["授权配置无效。请检查 YAML 格式、角色列表和字段。", "Invalid authorization configuration. Check the YAML syntax, role list and fields."],
  AUTHORIZATION_ROLE_INVALID: ["角色配置无效或重复。请检查角色标识、名称和范围。", "Invalid or duplicate role. Check role keys, names and scopes."],
  AUTHORIZATION_SCOPE_INVALID: ["授权范围无效。请核对角色和操作的适用范围。", "Invalid grant scope. Check role and action scopes."],
  AUTHORIZATION_ACTION_INVALID: ["角色包含未知或不允许的操作。请核对权限清单和授权范围。", "Unknown or forbidden action. Check the permission catalog and grant scope."],
  AUTHORIZATION_ACTION_DUPLICATE: ["角色重复授权。请检查通配符和单项授权是否重叠。", "Duplicate action. Check for overlapping wildcards and explicit grants."],
  AUTHORIZATION_ROLE_IN_USE: ["角色仍在使用。请先处理角色绑定和待接受的邀请。", "Role is in use. Resolve assignments and pending invitations before changing or removing it."],
  AUTHORIZATION_ROLE_REQUIRED: ["缺少必需角色。请检查默认角色及其范围。", "Required role missing. Check the default roles and their scopes."],
  AUTHORIZATION_ROLE_UNKNOWN: ["找不到对应范围的角色。请核对角色配置并同步权限。", "Role not found in this scope. Check role settings and synchronize permissions."],
} as const satisfies Record<typeof authorizationErrorCodes[number], readonly [string, string]>;
const diagnostics = { ...failures, ...authorizationFailures };

// Drizzle wraps PostgreSQL errors. Read only known signals, never SQL, paths, server detail or stack.
function classify(stage: Stage, error: unknown): keyof typeof diagnostics {
  if (!["DATABASE_OPEN", "MIGRATION", "AUTHORIZATION_SYNC", "ADMIN_BOOTSTRAP", "SERVER_START"].includes(stage)) return stage;
  for (let depth = 0; depth < 4 && error instanceof Error; depth++, error = error.cause) {
    const code = "code" in error ? error.code : undefined;
    if ((stage === "AUTHORIZATION_SYNC" || stage === "SERVER_START" || stage === "ADMIN_BOOTSTRAP") &&
        typeof code === "string" && Object.hasOwn(authorizationFailures, code)) return code as keyof typeof authorizationFailures;
    switch (code) {
      case "28P01": case "28000": return "DATABASE_AUTH";
      case "3D000": return "DATABASE_MISSING";
      case "42501": return "DATABASE_PERMISSION";
      case "42P01": case "42703": return "DATABASE_SCHEMA";
      case "P0001": return stage === "MIGRATION" ? "MIGRATION_BLOCKED" : stage;
      case "ECONNREFUSED": case "ENOTFOUND": case "EAI_AGAIN": case "ETIMEDOUT":
      case "ECONNRESET": case "CONNECTION_CLOSED": case "CONNECT_TIMEOUT": case "57P03":
        return "DATABASE_CONNECT";
    }
  }
  return stage;
}

/** Format only internal configuration errors or a safe stage summary at the process boundary. */
export function operatorMessage(stage: Stage, error: unknown, env: Environment = process.env) {
  if (error instanceof ConfigurationError) return "[CONFIG_INVALID] " + (english(env) ? error.en : error.zh);
  const code = classify(stage, error);
  return "[" + code + "] " + diagnostics[code][english(env) ? 1 : 0];
}

/** Commands own cleanup. A rejected command prints one diagnostic and keeps the original failure status. */
export async function runOperatorCommand(stage: Stage, run: (setStage: (next: Stage) => void) => Promise<void>) {
  try {
    await run(next => { stage = next; });
  } catch (error) {
    console.error(operatorMessage(stage, error));
    process.exitCode = 1;
  }
}
