/** SDK clients keep the original diagnostic for local debugging. The CLI prints
 * only these public instructions, never compiler output or manifest values. */
const diagnostics = {
  SDK_MANIFEST_INVALID: "Check the extension declaration and its static contracts.",
  SDK_GROUP_DUPLICATE: "A navigation group key is duplicated or reserved.",
  SDK_GROUP_CONFLICT: "Use the same title, order and icon for shared navigation groups.",
  SDK_GROUP_MISSING: "Declare the navigation group before using it.",
  SDK_GROUP_SCOPE: "Workspace pages cannot use administration groups.",
  SDK_PAGE_BINDING: "Check for missing or duplicate page bindings.",
  SDK_PAGE_SCOPE: "Resource pages require platform access in the administration area.",
  SDK_MODELS_REQUIRED: "The models capability requires a POST operation or scheduled task.",
  SDK_STORAGE_REQUIRED: "The storage capability requires a server operation or scheduled task.",
  SDK_STREAM_METHOD: "Use POST for streaming operations.",
  SDK_DUPLICATE_KEY: "Duplicate declaration key.",
  SDK_DIRECTORY_REQUIRED: "The policy requires a directory source.",
  SDK_TOOL_INVALID: "Check resource text and the 16-field limit for each form.",
  SDK_GET_INPUT: "GET operations do not accept input.",
  SDK_PUT_ACCESS: "PUT configuration operations require platform access.",
  SDK_ENTRY_MISMATCH: "The entry files do not match the manifest.",
  SDK_ENTRY_IMPORT: "Remove external imports, native modules and dynamic loaders. Use the host React.",
  SDK_BUILD_RESOLVE: "Check import paths and install locked dependencies on the build machine.",
  SDK_BUILD_OUTPUT: "Bundle a single ESM file without extra assets or native modules.",
  SDK_ENTRY_EXPORT: "Check the server activate and web register exports.",
  SDK_ARCHIVE_LIMIT: "The extension archive exceeds the size limit.",
  SDK_ARCHIVE_ENTRY: "Invalid ZIP entry.",
  SDK_ARCHIVE_FORMAT: "Rebuild the archive with the SDK.",
  SDK_ENTRY_INVALID: "Check the syntax of server.mjs and web.mjs.",
  SDK_USAGE: "Run bun run extension:pack <directory> [output].",
  SDK_READ_FAILED: "Cannot read extension sources. Check the file permissions.",
  SDK_WRITE_FAILED: "Cannot write extension.zip. Check the output directory.",
} as const;

export class SdkError extends Error {
  constructor(readonly code: keyof typeof diagnostics, message: string, readonly params?: Readonly<Record<string, string>>) {
    super(message);
  }
}

export function packDiagnostic(code: SdkError["code"]) {
  return `[${code}] ${diagnostics[code]}`;
}
