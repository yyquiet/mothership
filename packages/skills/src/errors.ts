import { PublicationError } from "@mothership/publications";

export const skillErrorCodes = [
  "SKILL_VERSION_MISSING",
  "SKILL_FILE_MISSING",
  "SKILL_DRAFT_UNCHANGED",
  "SKILL_BATCH_LIMIT",
  "SKILL_ROOT_MISSING",
  "SKILL_PATH_COUNT_MISMATCH",
  "SKILL_BATCH_SIZE_LIMIT",
  "SKILL_OVERRIDE_MISSING",
  "SKILL_OVERRIDE_INVALID_LAYOUT",
  "SKILL_OVERRIDE_NAME_MISMATCH",
  "SKILL_PACKAGE_LIMIT",
  "SKILL_FILE_SIZE_LIMIT",
  "SKILL_AMBIGUOUS_NAME",
  "SKILL_DUPLICATE_NAME",
  "SKILL_SELECTION_INVALID",
  "SKILL_REINSPECT",
  "SKILL_METADATA_MISMATCH",
  "SKILL_PATH_UNSAFE",
  "SKILL_PATH_CONFLICT",
  "SKILL_NAME_INVALID",
  "SKILL_DESCRIPTION_INVALID",
  "SKILL_DIRECTORY_MISMATCH",
  "SKILL_FIELD_UNSUPPORTED",
  "SKILL_BOOLEAN_REQUIRED",
  "SKILL_YAML_INVALID",
  "SKILL_MANIFEST_INVALID",
  "SKILL_DIGEST_MISMATCH",
  "SKILL_ZIP_INVALID",
  "SKILL_ZIP_ENTRIES_LIMIT",
  "SKILL_ZIP_SPECIAL_FILE",
  "SKILL_ZIP_ENCRYPTED",
  "SKILL_ZIP_SIZE_INVALID",
  "SKILL_ZIP_SIZE_LIMIT",
  "SKILL_ZIP_ENTRY_INVALID",
  "SKILL_ZIP_READ_FAILED",
  "SKILL_ZIP_CHECK_FAILED",
  "SKILL_UPLOAD_FORMAT",
  "SKILL_FORM_INVALID",
  "SKILL_PATHS_INVALID",
  "SKILL_DRAFT_CHANGED",
  "SKILL_REVISION_CHANGED",
  "SKILL_MISSING",
  "SKILL_DRAFT_MISSING",
  "SKILL_ACCESS_DENIED",
  "SKILL_ARTIFACT_INVALID",
  "SKILL_PREVIEW_EXPIRED",
  "SKILL_ARTIFACT_UNAVAILABLE",
  "SKILL_OUTSIDE_ROOT",
  "SKILL_STAGING_FAILED",
  "SKILL_IMPORT_FAILED",
] as const;

type LimitArgs =
  | [code: "SKILL_BATCH_LIMIT", params: { limit: number; maxBytes?: never; maxFiles?: never }]
  | [code: "SKILL_PACKAGE_LIMIT", params: { maxBytes: number; maxFiles: number; limit?: never }]
  | [code: "SKILL_BATCH_SIZE_LIMIT" | "SKILL_FILE_SIZE_LIMIT" | "SKILL_ZIP_SIZE_LIMIT",
     params: { maxBytes: number; maxFiles?: never; limit?: never }];

/** Compatibility descriptions and localized parameters come from the same limits. */
export class SkillLimitError extends PublicationError {
  readonly params: LimitArgs[1];
  constructor(...[code, params]: LimitArgs) {
    const bytes = code === "SKILL_BATCH_LIMIT" ? "" : params.maxBytes / (1024 * 1024) + " MiB";
    super(413, code === "SKILL_BATCH_LIMIT" ? `一次最多上传 ${params.limit} 个 Skill`
      : code === "SKILL_PACKAGE_LIMIT" ? `单个 Skill 最多 ${params.maxFiles} 个文件和 ${bytes}`
      : code === "SKILL_FILE_SIZE_LIMIT" ? "单个文件最多 " + bytes
      : code === "SKILL_ZIP_SIZE_LIMIT" ? "ZIP 解压后超过 " + bytes : "一次上传最多 " + bytes, code);
    // Inspection failures are persisted without passing through the HTTP error projector.
    this.params = code === "SKILL_BATCH_LIMIT" ? { limit: params.limit }
      : code === "SKILL_PACKAGE_LIMIT" ? { maxBytes: params.maxBytes, maxFiles: params.maxFiles }
      : { maxBytes: params.maxBytes };
  }
}

/** Never copy filesystem or archive parser exceptions into the saved inspection or import result. */
export function skillFailure(error: unknown, phase: "inspect" | "import") {
  if (error instanceof PublicationError && error.code) return {
    code: error.code, error: error.message,
    ...(error instanceof SkillLimitError ? { details: { params: error.params } } : {}),
  };
  return phase === "inspect" ? { code: "SKILL_STAGING_FAILED", error: "Skill 制品暂时无法保存" }
    : { code: "SKILL_IMPORT_FAILED", error: "Skill 导入失败，请重试" };
}
