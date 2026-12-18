import { extensionErrorCodes } from "../contracts";
import type { CommonErrorCode } from "@mothership/api/contracts";
import { ContractError, SdkError } from "@mothership/console-sdk";
import { ZodError } from "zod";

// Only these host diagnostics can be stored with an activation. No exception objects or configuration values.
const loadMessages = {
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
  constructor(readonly status: number, message: string, readonly code: Code, readonly params?: { maxBytes: number } | { location: string }) {
    super(message);
    // A handler can catch and rethrow an error from a host capability. Its public fields must stay host-owned.
    if (params) Object.freeze(params);
    Object.freeze(this);
  }
}

/** Use the same approved description when a load check also runs during upload. */
export function loadError(status: number, code: LoadCode) {
  return new ExtensionError(status, loadMessages[code], code);
}

/** Keep only SDK reasons explicitly registered by the host. Never forward a manifest value as the reason. */
export function packageError(error: unknown) {
  if (error instanceof ContractError && error.code === "SDK_WORKER_INCOMPATIBLE")
    return new ExtensionError(422, loadMessages.EXTENSION_SDK_WORKER_INCOMPATIBLE, "EXTENSION_CONTRACT_INVALID", { location: "manifest.json.server" });
  if (error instanceof ContractError && error.code === "SDK_MANIFEST_INVALID")
    return new ExtensionError(422, loadMessages.EXTENSION_CONTRACT_INVALID, "EXTENSION_CONTRACT_INVALID", { location: error.location });
  if (error instanceof SdkError) {
    const code = `EXTENSION_${error.code}` as const;
    if (Object.hasOwn(loadMessages, code)) {
      const message = safePackageMessage(error.message, code) ? error.message : loadMessages[code as LoadCode];
      return new ExtensionError(422, message, code as LoadCode);
    }
  }
  return loadError(422, error instanceof ZodError ? "EXTENSION_SDK_MANIFEST_INVALID" : "EXTENSION_PACKAGE_INVALID");
}

export type LoadFailure = { code: LoadCode; message: string };
export function loadFailure(code: LoadCode, message: string = loadMessages[code]): LoadFailure {
  return { code, message };
}

export function activationFailure(error: unknown, fallback: LoadCode): LoadFailure {
  // 激活记录没有 params 列。保留可恢复原因，同时维持上传及版本选择接口的既有契约码。
  if (error instanceof ExtensionError && error.code === "EXTENSION_CONTRACT_INVALID" &&
      error.params && "location" in error.params && error.params.location === "manifest.json.server")
    return loadFailure("EXTENSION_SDK_WORKER_INCOMPATIBLE");
  if (error instanceof ExtensionError && Object.hasOwn(loadMessages, error.code))
    return loadFailure(error.code as LoadCode, safePackageMessage(error.message, error.code)
      ? error.message : undefined);
  return loadFailure(fallback);
}

// Old hosts can overwrite the message without updating the code. Validate the pair, never infer a missing code.
const sdkDescriptions = {
  EXTENSION_SDK_VERSION_INCOMPATIBLE: /^SDK [\d.v~^<>=*| xX-]{1,128} 与当前 \d+\.\d+\.\d+ 不兼容$/u,
  EXTENSION_SDK_POINT_MISSING: /^缺少扩展点 [A-Za-z][A-Za-z0-9.-]{0,63}$/u,
  EXTENSION_SDK_ENTRY_IMPORT: /^入口必须为独立模块 (?:server|web)\.mjs$/u,
  EXTENSION_SDK_GROUP_DUPLICATE: /^导航分组重复或使用内置标识 [a-z][a-z0-9-]{0,63}$/u,
  EXTENSION_SDK_GROUP_MISSING: /^导航分组未声明 [a-z][a-z0-9-]{0,63}$/u,
  EXTENSION_SDK_GROUP_SCOPE: /^导航工作区不能使用管理区内置分组 [a-z][a-z0-9-]{0,63}$/u,
  EXTENSION_SDK_PAGE_BINDING: /^导航资源页面未声明或被重复绑定 [a-z][a-z0-9-]{0,63}$/u,
  EXTENSION_SDK_PAGE_SCOPE: /^导航资源页面必须使用管理区平台权限$/u,
} satisfies Partial<Record<LoadCode, RegExp>>;

export function safePackageMessage(message: string, code = "EXTENSION_PACKAGE_INVALID") {
  if (code === "EXTENSION_PACKAGE_INVALID") return Object.values(sdkDescriptions).some(pattern => pattern.test(message));
  return Object.hasOwn(sdkDescriptions, code) && sdkDescriptions[code as keyof typeof sdkDescriptions].test(message);
}

const legacyMessages = new Set<string>([...Object.values(loadMessages), "配置字段类型变化，请改用新字段", "清单声明的 SDK 版本不兼容。", "归档读取或配置解密失败"]);
export function publicLoadFailure(failure: string | null, code: string | null) {
  if (!failure) return { failure: null, failureCode: null };
  const group = /^导航分组冲突 [a-z][a-z0-9-]{0,63}，请调整扩展版本$/u.test(failure);
  const sdk = safePackageMessage(failure);
  const known = code && Object.hasOwn(loadMessages, code) && (
    loadMessages[code as LoadCode] === failure || (code === "EXTENSION_GROUP_CONFLICT" && group) ||
    (sdk && safePackageMessage(failure, code))
  );
  return {
    failure: legacyMessages.has(failure) || group || sdk ? failure : "扩展加载失败，请检查扩展包和配置",
    failureCode: known ? code : null,
  };
}
