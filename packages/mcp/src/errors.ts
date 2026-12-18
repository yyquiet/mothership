import type { McpTestReport, McpTestStage } from "../contracts";
import { PublicationError } from "@mothership/publications";

export const mcpLimits = { pages: 100, tools: 1000, toolBytes: 1_048_576, configBytes: 512 * 1024, fields: 50 };
const capacityMessage = `MCP 工具列表超过 ${mcpLimits.tools} 个工具或 ${mcpLimits.toolBytes / 1_048_576} MiB 的容量上限。`;

// Older clients receive the original generic validation text for all of these settings.
const invalidSettings = "MCP connection settings are invalid";
const operationMessages = {
  MCP_CONFIG_INVALID: "MCP configuration is invalid",
  MCP_SETTINGS_INVALID: invalidSettings,
  MCP_FIELD_DUPLICATE: invalidSettings,
  MCP_FIELD_LIMIT: invalidSettings,
  MCP_FIELD_PRIVATE: "原私密值转为普通配置需要重新输入。",
  MCP_ARGS_PRIVATE: "原敏感参数转为普通配置需要重新输入。",
  MCP_ENDPOINT_INVALID: "Enter a valid HTTP or HTTPS MCP endpoint",
  MCP_ENDPOINT_UNSAFE: "MCP endpoint must use HTTP or HTTPS without address credentials or a fragment",
  MCP_HEADER_INVALID: invalidSettings,
  MCP_BEARER_INVALID: invalidSettings,
  MCP_AUTH_CONFLICT: invalidSettings,
  MCP_QUERY_INVALID: invalidSettings,
  MCP_ENDPOINT_TOO_LONG: invalidSettings,
  MCP_IMAGE_INVALID: invalidSettings,
  MCP_COMMAND_INVALID: invalidSettings,
  MCP_ENV_INVALID: invalidSettings,
  MCP_CONFIG_UNREADABLE: "MCP configuration could not be decrypted",
  MCP_CONFIG_REQUIRED: "MCP connection needs to be configured",
  MCP_TEST_CHANGED: "MCP draft or test changed; reload and retry",
  MCP_TEST_REQUIRED: "Test the current MCP draft successfully before publishing",
  MCP_RESOURCE_MISSING: "Resource not found",
  MCP_VERSION_MISSING: "Version not found",
  MCP_REVISION_CHANGED: "Resource revision changed; reload and retry",
  MCP_JSON_REQUIRED: "JSON required",
  MCP_JSON_INVALID: "Invalid JSON",
  MCP_CONFIG_TOO_LARGE: "MCP configuration is too large",
  MCP_REQUEST_INVALID: "MCP request is invalid",
  MCP_OPERATION_UNAVAILABLE: "MCP operation unavailable",
  MCP_REPUBLISH_REQUIRED: "请重新配置、测试并发布此 MCP。",
  SIGN_IN_REQUIRED: "Sign in required",
};

export const testMessages = {
  MCP_TEST_CONNECTION_FAILED: "无法连接 MCP 端点或启动工具沙盒。",
  MCP_TEST_INITIALIZE_FAILED: "MCP 初始化失败，请核对配置和服务凭据。",
  MCP_TEST_DISCOVERY_FAILED: "MCP 工具列表读取失败，请检查上游服务。",
  MCP_TEST_AUTH_FAILED: "上游拒绝认证，请核对服务凭据与访问权限。",
  MCP_TEST_RATE_LIMITED: "MCP 上游请求受限，请稍后重试。",
  MCP_TEST_TIMEOUT: "MCP 请求超时，请检查服务状态后重试。",
  MCP_TEST_INTERRUPTED: "MCP 测试已中断，请重试。",
  MCP_TEST_CREDENTIALS_MISSING: "请重新填写缺失的服务凭据或参数，或明确移除该配置项。",
  MCP_TEST_CONFIG_UNREADABLE: "MCP 配置无法读取。",
  MCP_TEST_TOOL_DUPLICATE: "MCP 工具列表包含重复名称。",
  MCP_TEST_TOOL_SENSITIVE: "MCP 工具定义包含服务凭据。",
  MCP_TEST_TOOL_SCHEMA_INVALID: "MCP 工具包含无效或不受支持的输入 Schema。",
  MCP_TEST_CURSOR_INVALID: "MCP 工具列表返回重复或无效的分页游标。",
  MCP_TEST_TOOL_LIMIT: capacityMessage,
  MCP_TEST_SIZE_LIMIT: capacityMessage,
  MCP_TEST_PAGE_LIMIT: `MCP 工具列表超过 ${mcpLimits.pages} 页的分页上限。`,
  MCP_TEST_SANDBOX_UNAVAILABLE: "工具沙盒不可用，请检查沙盒配置和容量。",
  MCP_TEST_SANDBOX_FAILED: "工具沙盒启动失败，请检查运行环境。",
  MCP_TEST_PROCESS_FAILED: "工具进程启动失败，请检查启动命令和运行环境。",
};

export const mcpErrorCodes = [...Object.keys(operationMessages).filter(code => code !== "SIGN_IN_REQUIRED"), ...Object.keys(testMessages)];

/** Preserve publication transaction semantics while supplying local errors to both route sets. */
export class McpOperationError extends PublicationError {
  declare readonly params?: { maxBytes: number } | { limit: number };
  constructor(status: number, readonly code: keyof typeof operationMessages) {
    super(status, operationMessages[code]);
    if (code === "MCP_CONFIG_TOO_LARGE") this.params = { maxBytes: mcpLimits.configBytes };
    if (code === "MCP_FIELD_LIMIT") this.params = { limit: mcpLimits.fields };
  }
}

type FailedReport = Extract<McpTestReport, { state: "failed" }>;
type Params = NonNullable<FailedReport["details"]>["params"];

/** Only fixed, safe failure descriptions can cross the upstream boundary. */
export class McpUpstreamError extends Error {
  constructor(readonly stage: McpTestStage, readonly code: keyof typeof testMessages, readonly params?: Params) {
    super(testMessages[code]);
  }
}
