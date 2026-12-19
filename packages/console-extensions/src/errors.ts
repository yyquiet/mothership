import { extensionErrorCodes, runtimeCleanupErrors, type LoadFailureRecord } from "../contracts";
import { projectErrorParams, type CommonErrorCode, type FailureParams } from "@mothership/api/contracts";
import { ContractError, SdkError } from "@mothership/console-sdk";
import { ZodError } from "zod";

// Only these host diagnostics can be stored with an activation. No exception objects or configuration values.
const loadMessages = {
  EXTENSION_SERVICE_REQUIRED: "Required service unavailable. Check versions, signatures and provider bindings.",
  EXTENSION_SERVICE_CONFLICT: "Invalid or conflicting service binding.",
  EXTENSION_SERVICE_RESERVED: "The platform has not opened this contract for replacement.",
  EXTENSION_SERVICE_CYCLE: "Service dependency cycle detected.",
  EXTENSION_SERVICE_UNAVAILABLE: "Service provider unavailable.",
  EXTENSION_CONTRACT_INVALID: "Invalid extension contract.",
  EXTENSION_SAFE_MODE: "安全模式，已跳过外部代码",
  EXTENSION_ARCHIVE_MISSING: "扩展归档不存在，请重新上传已确认的扩展包",
  EXTENSION_ARCHIVE_READ_FAILED: "归档读取失败",
  EXTENSION_KEY_MISMATCH: "包键不符",
  EXTENSION_GROUP_CONFLICT: "导航分组冲突",
  EXTENSION_BRAND_ACTIVE: "已有生效的品牌扩展",
  EXTENSION_CONFIG_DECRYPT_FAILED: "配置解密失败，请检查部署密钥",
  EXTENSION_ACTIVATION_FAILED: "激活失败，请检查服务端入口和处理器声明",
  EXTENSION_ACTIVATION_TIMEOUT: "激活超时，请检查服务端入口",
  EXTENSION_PACKAGE_INVALID: "无效扩展包，请用对应 SDK 打包",
  EXTENSION_SDK_MANIFEST_INVALID: "请检查 manifest.json 的格式和必填字段。",
  EXTENSION_SDK_GROUP_DUPLICATE: "导航分组标识重复或已被保留。",
  EXTENSION_SDK_GROUP_MISSING: "请先声明使用的导航分组。",
  EXTENSION_SDK_GROUP_SCOPE: "工作区不能使用管理区分组。",
  EXTENSION_SDK_PAGE_BINDING: "请检查资源页面声明和重复绑定。",
  EXTENSION_SDK_PAGE_SCOPE: "资源页面必须使用管理区平台权限。",
  EXTENSION_SDK_WORKER_INCOMPATIBLE: "Rebuild the extension with the current Worker contract (manifest.json.server).",
  EXTENSION_SDK_VERSION_INCOMPATIBLE: "声明的宿主契约版本不兼容。",
  EXTENSION_SDK_POINT_MISSING: "缺少所需的扩展点。",
  EXTENSION_SDK_SCHEDULE_REQUIRED: "请同时提供 schedules 能力和任务声明。",
  EXTENSION_SDK_MODELS_REQUIRED: "models 需要 POST 操作或定时任务。",
  EXTENSION_SDK_STORAGE_REQUIRED: "storage 需要服务端操作或定时任务。",
  EXTENSION_SDK_STREAM_METHOD: "流式操作仅支持 POST。",
  EXTENSION_SDK_DUPLICATE_KEY: "声明键重复。",
  EXTENSION_SDK_DIRECTORY_REQUIRED: "策略缺少目录来源。",
  EXTENSION_SDK_GET_INPUT: "GET 操作不接受输入。",
  EXTENSION_SDK_PUT_ACCESS: "PUT 配置操作需要平台权限。",
  EXTENSION_SDK_ENTRY_MISMATCH: "清单与入口文件不匹配。",
  EXTENSION_SDK_ENTRY_IMPORT: "请将入口和依赖打包为独立模块。",
  EXTENSION_SDK_ENTRY_EXPORT: "请检查服务端 activate 和前端 register 导出。",
  EXTENSION_SDK_ARCHIVE_ENTRY: "无效 ZIP 条目。",
  EXTENSION_SDK_ARCHIVE_FORMAT: "请使用 SDK 重新打包。",
  EXTENSION_BRAND_INVALID: "品牌配置无效",
  EXTENSION_DIRECTORY_CONFIG_UNSUPPORTED: "目录包不支持在线配置",
  EXTENSION_TOOL_INVALID: "无效的工具声明",
  EXTENSION_PERMISSION_INVALID: "只允许当前范围内已登记且不依赖资源归属或授权的动作",
  EXTENSION_STORAGE_UNCONFIGURED: "未配置对象存储",
  EXTENSION_ARCHIVE_DIGEST_MISMATCH: "归档摘要不符",
  EXTENSION_CONFIG_TYPE_CHANGED: "Retained configuration does not match the field declaration.",
} as const;
type LoadCode = keyof typeof loadMessages;

export const consoleExtensionErrorCodes = [
  ...Object.keys(loadMessages).filter(code => code !== "EXTENSION_CONTRACT_INVALID") as LoadCode[],
  ...extensionErrorCodes,
  "EXTENSION_WORKER_RETRY_INVALID",
  "EXTENSION_MODEL_STREAM_LIMIT",
  "EXTENSION_CALL_LIMIT",
  "EXTENSION_SERVICE_RECHECK_LIMIT",
  "EXTENSION_INACTIVE",
  "EXTENSION_DISABLED",
  "EXTENSION_ENTRY_NOT_FOUND",
  "EXTENSION_GENERATION_CHANGED",
  "EXTENSION_RETAINED_CONFIG_INCOMPATIBLE",
  "EXTENSION_FILE_ACCESS_DENIED",
  "EXTENSION_CONFIG_ACCESS_DENIED",
  "EXTENSION_MODEL_INPUT_INVALID",
  "EXTENSION_MODEL_FAILED",
  "EXTENSION_OPERATION_NOT_FOUND",
  "EXTENSION_OPERATION_INPUT_INVALID",
  "EXTENSION_CONFIG_READ_ONLY",
  "EXTENSION_OPERATION_ABORTED",
  "EXTENSION_OUTPUT_INVALID",
  "EXTENSION_FILE_SIZE_LIMIT",
  "EXTENSION_FILE_PATH_INVALID",
  "EXTENSION_FILE_READ_ONLY",
  "EXTENSION_FILE_ENCODING_INVALID",
  "EXTENSION_FILE_CONTENT_INVALID",
  "EXTENSION_FILE_LIST_INVALID",
  "EXTENSION_ORGANIZATION_INVALID",
  "EXTENSION_UNINSTALL_INVALID",
  "EXTENSION_PACKAGE_SIZE_LIMIT",
  "EXTENSION_CONFIG_REVISION_INVALID",
  "EXTENSION_CONFIRMATION_REQUIRED",
  "EXTENSION_SELECTION_INVALID",
  "EXTENSION_CONFIRMATION_MISMATCH",
  "EXTENSION_ARCHIVE_REPAIR_FAILED",
  "EXTENSION_ARCHIVE_VERIFICATION_FAILED",
  "EXTENSION_RESTART_CONFLICT",
  "EXTENSION_IMPACT_UNAVAILABLE",
  "EXTENSION_IMPACT_INCOMPLETE",
  "EXTENSION_RESTART_INVALID",
  "EXTENSION_MANUAL_RESTART_REQUIRED",
  "EXTENSION_RESTART_IMPACT_UNAVAILABLE",
  "EXTENSION_VERSION_CONFLICT",
  "EXTENSION_BRAND_CONFLICT",
  "EXTENSION_RETAINED_CONFIG_UNREADABLE",
  "EXTENSION_RETAINED_PROTOCOL_INCOMPATIBLE",
  "EXTENSION_STATE_CHANGED",
  "EXTENSION_CLEANUP_PENDING",
  "EXTENSION_RUNTIME_CLEANUP_PENDING",
  "EXTENSION_CLEANUP_RETRY_INVALID",
  ...Object.values(runtimeCleanupErrors),
  "EXTENSION_RETAINED_DATA_UNAVAILABLE",
  "EXTENSION_NOT_INSTALLED",
  "EXTENSION_UNINSTALLED",
  "EXTENSION_CLEANUP_UNKNOWN",
  "EXTENSION_ARCHIVE_SAVE_FAILED",
  "EXTENSION_UNINSTALL_SAFE_MODE",
  "EXTENSION_UNINSTALL_ACTIVE",
  "EXTENSION_RESTART_ACCEPTED",
  "EXTENSION_CLEANUP_FAILED",
] as const;

type Code = typeof consoleExtensionErrorCodes[number] | CommonErrorCode;

export class ExtensionError extends Error {
  constructor(readonly status: number, message: string, readonly code: Code, readonly params?: FailureParams) {
    super(message);
    // A handler can catch and rethrow an error from a host capability. Its public fields must stay host-owned.
    if (params) Object.freeze(params);
    Object.freeze(this);
  }
}

/** Use the same approved description when a load check also runs during upload. */
export function loadError(status: number, code: LoadCode, params?: FailureParams) {
  return new ExtensionError(status, loadMessages[code], code, projectErrorParams(code, params));
}

/** Keep only SDK reasons explicitly registered by the host. Never forward a manifest value as the reason. */
export function packageError(error: unknown) {
  if (error instanceof ContractError && error.code === "SDK_MANIFEST_INVALID")
    return new ExtensionError(422, loadMessages.EXTENSION_CONTRACT_INVALID, "EXTENSION_CONTRACT_INVALID", { location: error.location });
  if (error instanceof SdkError) {
    const code = `EXTENSION_${error.code}` as const;
    if (Object.hasOwn(loadMessages, code)) {
      return loadError(422, code as LoadCode, error.params);
    }
  }
  return loadError(422, error instanceof ZodError ? "EXTENSION_SDK_MANIFEST_INVALID" : "EXTENSION_PACKAGE_INVALID");
}

export type LoadFailure = { code: LoadCode; params?: FailureParams };
export function loadFailure(code: LoadCode, params?: FailureParams): LoadFailure {
  const projected = projectErrorParams(code, params);
  return projected ? { code, params: projected } : { code };
}

export function activationFailure(error: unknown, fallback: LoadCode): LoadFailure {
  if (error instanceof ExtensionError && Object.hasOwn(loadMessages, error.code))
    return loadFailure(error.code as LoadCode, error.params);
  return loadFailure(fallback);
}

export function publicLoadFailure(stored: LoadFailureRecord | null | undefined): LoadFailureRecord | null {
  if (!stored) return null;
  if (typeof stored !== "object" || typeof stored.code !== "string" || !Object.hasOwn(loadMessages, stored.code))
    return { code: "EXTENSION_ACTIVATION_FAILED" };
  const params = projectErrorParams(stored.code, stored.params);
  return params ? { code: stored.code, params } : { code: stored.code };
}
