/** SDK clients keep the original diagnostic for local debugging. The CLI prints
 * only these public instructions, never compiler output or manifest values. */
const diagnostics = {
  SDK_MANIFEST_INVALID: ["请检查 manifest.json 的格式和必填字段。", "Check the format and required fields of manifest.json."],
  SDK_GROUP_DUPLICATE: ["导航分组标识重复或已被保留。", "A navigation group key is duplicated or reserved."],
  SDK_GROUP_CONFLICT: ["请统一同名分组的标题、顺序和图标。", "Use the same title, order and icon for shared navigation groups."],
  SDK_GROUP_MISSING: ["请先声明使用的导航分组。", "Declare the navigation group before using it."],
  SDK_GROUP_SCOPE: ["工作区不能使用管理区分组。", "Workspace pages cannot use administration groups."],
  SDK_PAGE_BINDING: ["请检查资源页面声明和重复绑定。", "Check for missing or duplicate page bindings."],
  SDK_PAGE_SCOPE: ["资源页面必须使用管理区平台权限。", "Resource pages require platform access in the administration area."],
  SDK_VERSION_INCOMPATIBLE: ["清单声明的 SDK 版本不兼容。", "The SDK version in the manifest is incompatible."],
  SDK_POINT_MISSING: ["缺少所需的扩展点。", "A required extension point is unavailable."],
  SDK_SCHEDULE_REQUIRED: ["请同时提供 schedules 能力和任务声明。", "Declare the schedules capability together with scheduled tasks."],
  SDK_MODELS_REQUIRED: ["models 需要 POST 操作或定时任务。", "The models capability requires a POST operation or scheduled task."],
  SDK_STORAGE_REQUIRED: ["storage 需要服务端操作或定时任务。", "The storage capability requires a server operation or scheduled task."],
  SDK_STREAM_METHOD: ["流式操作仅支持 POST。", "Use POST for streaming operations."],
  SDK_DUPLICATE_KEY: ["声明键重复。", "Duplicate declaration key."],
  SDK_DIRECTORY_REQUIRED: ["策略缺少目录来源。", "The policy requires a directory source."],
  SDK_GET_INPUT: ["GET 操作不接受输入。", "GET operations do not accept input."],
  SDK_PUT_ACCESS: ["PUT 配置操作需要平台权限。", "PUT configuration operations require platform access."],
  SDK_ENTRY_MISMATCH: ["清单与入口文件不匹配。", "The entry files do not match the manifest."],
  SDK_ENTRY_IMPORT: ["请将入口和依赖打包为独立模块。", "Bundle each entry and its dependencies into a standalone module."],
  SDK_ENTRY_EXPORT: ["请检查服务端 activate 和前端 register 导出。", "Check the server activate and web register exports."],
  SDK_ARCHIVE_LIMIT: ["扩展包超出大小限制。", "The extension archive exceeds the size limit."],
  SDK_ARCHIVE_ENTRY: ["无效 ZIP 条目。", "Invalid ZIP entry."],
  SDK_ARCHIVE_FORMAT: ["请使用 SDK 重新打包。", "Rebuild the archive with the SDK."],
  SDK_ENTRY_INVALID: ["无法解析入口，请检查 server.mjs 和 web.mjs。", "Check the syntax of server.mjs and web.mjs."],
  SDK_READ_FAILED: ["无法读取扩展源文件，请检查文件权限。", "Cannot read extension sources. Check the file permissions."],
  SDK_WRITE_FAILED: ["无法写入 extension.zip，请检查输出目录。", "Cannot write extension.zip. Check the output directory."],
} as const;

export class SdkError extends Error {
  constructor(readonly code: keyof typeof diagnostics, message: string) { super(message); }
}

/** The standalone CLI has no control-plane dependencies or language storage. */
export function packDiagnostic(code: SdkError["code"], language: string) {
  return `[${code}] ${diagnostics[code][/^en(?:[-_.]|$)/i.test(language) ? 1 : 0]}`;
}
