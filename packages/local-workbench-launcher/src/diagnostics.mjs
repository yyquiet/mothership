import { DeviceProtocolError, PlatformError, uuid } from "./transport/platform.mjs";
import { text } from "./messages.mjs";

export class LauncherError extends Error {
  constructor(key) {
    super(key);
    this.key = key;
  }
}

// A code from another protocol, the wrong status, or a local exception cannot select a device message.
const deviceCodes = {
  INVALID_REQUEST: [400, "ARGUMENTS"], VALIDATION_FAILED: [422, "ARGUMENTS"],
  PAYLOAD_TOO_LARGE: [413, "ARGUMENTS"], UNSUPPORTED_MEDIA_TYPE: [415, "RESPONSE"],
  INVALID_PROOF: [401], ACCESS_REVOKED: [403], PERMISSION_DENIED: [403, "DENIED"],
  NOT_FOUND: [404], REDEMPTION_NOT_FOUND: [404, "PAIR_PENDING"],
  GENERATION_CHANGED: [409], PAIRING_CONSUMED: [409], PAIRING_STATE: [409, "PAIR_ARGS"],
  IDEMPOTENCY_CONFLICT: [409, "PAIR_ARGS"], PAIRING_EXPIRED: [410], PAIRING_SUPERSEDED: [410],
  RESOURCE_REVOKED: [410, "REVOKED"], RATE_LIMITED: [429], BUSY: [503],
};

export function deviceDiagnostic(error) {
  if (!(error instanceof PlatformError)) return;
  const { status, code, requestId } = error;
  const rule = Object.hasOwn(deviceCodes, code) && deviceCodes[code];
  const key = rule && rule[0] === status ? rule[1] ?? code :
    status === 401 || status === 403 ? "DENIED" : status === 429 ? "RATE_LIMITED" : "REQUEST";
  return { key, ...(uuid(requestId) ? { requestId } : {}) };
}

export function describe({ key, requestId }, lang) {
  return text(key, lang) + (uuid(requestId) ? " (" + text("REQUEST_ID", lang) + " " + requestId + ")" : "");
}

export function errorText(error, lang) {
  if (error instanceof PlatformError) return describe(deviceDiagnostic(error), lang);
  if (error instanceof LauncherError || error instanceof DeviceProtocolError) return text(error.key, lang);
  if (error?.code === "ENOSPC") return text("DISK_FULL", lang);
  if (error?.code === "EACCES" || error?.code === "EPERM") return text("PERMISSIONS", lang);
  return text("FAILURE", lang);
}

const runtimeErrors = new Set(["DOWNLOAD_FAILED", "INTEGRITY_FAILED", "START_FAILED", "RELEASE_CHANGED",
  "INCOMPATIBLE_BASE", "STOP_FAILED", "ROLLBACK_FAILED", "INTERRUPTED"]);

// Never expose the runtime selection, history, or an untrusted persisted error string on local control.
export function runtimeDiagnostic({ operation, lastError }, state) {
  if (state === "failed" && runtimeErrors.has(lastError)) return { errorCode: lastError };
  if (!["failed", "rolledBack"].includes(operation?.phase)) return;
  return { phase: operation.phase, errorCode: runtimeErrors.has(operation.errorCode) ? operation.errorCode : undefined };
}

const startupReasons = new Set(["NATIVE_READY_TIMEOUT", "NATIVE_PROCESS_EXITED", "EXTENSIONS_FAILED",
  "RESOURCE_SYNC_FAILED", "PREPARE_FAILED"]);

export function startupReason(value) {
  return startupReasons.has(value) ? value : undefined;
}

export function statusText(status, lang) {
  if (status.revoked) return describe(status.deviceError ?? { key: "REVOKED" }, lang);
  if (status.stopping) return text("STOPPING", lang);
  const update = status.runtime;
  if (status.connected && status.dshState === "failed" && (!update || update.errorCode === "START_FAILED")) {
    const reason = text(startupReason(status.startupFailure) ?? "DSH_FAILED", lang);
    return reason + "\n" + text(update ? "CHECK_AND_START" : "RESTART_DSH", lang);
  }
  const ready = status.connected && status.dshState === "ready";
  const lines = [text(status.dshState === "failed" ? "DSH_FAILED" : ready ? "READY" : "CONNECTING", lang)];
  if (!status.connected && status.controlError) lines.push(describe(status.controlError, lang));
  if (status.credentialError) lines.push(describe(status.credentialError, lang));
  if (ready && status.directUnavailable) lines.push(text("DIRECT_UNAVAILABLE", lang));
  if (update?.phase === "rolledBack") lines.push(text("ROLLED_BACK", lang));
  if (update?.phase === "failed") lines.push(text("UPDATE_FAILED", lang));
  if (runtimeErrors.has(update?.errorCode)) lines.push(text(update.errorCode, lang));
  return lines.join(" ");
}
