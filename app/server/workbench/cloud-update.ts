import type { DshReleaseDescriptor, DshUpdateOperation, DshUpdateRequest, DshUpdateStatus } from "@mothership/dsh-integration/contracts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digestPattern = /^[a-f0-9]{64}$/;

const isUuid = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
const isDigest = (value: unknown): value is string => typeof value === "string" && digestPattern.test(value);
const optionalDigest = (value: unknown): value is string | null => value === null || isDigest(value);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const relayErrors: Record<string, string> = {
  BUSY: "DSH 正在更新或重启，请稍候。",
  RELEASE_CHANGED: "可用的更新已变化，请重新确认。",
  INSTANCE_CHANGED: "工作台实例已变化，请刷新后重试。",
  STATE_CHANGED: "工作台状态已变化，请重新确认。",
  INCOMPATIBLE_BASE: "当前底座不兼容此更新，请联系管理员。",
  LEGACY_BASE: "当前底座暂不支持在线更新。",
  WORKSPACE_UNAVAILABLE: "当前没有可更新的云端工作台实例。",
  RELAY_UNREACHABLE: "暂时无法获取 DSH 状态，请检查工作台连接。",
  INVALID_REQUEST: "请求格式无效，请刷新后重试。",
  DOWNLOAD_FAILED: "无法下载 DSH 更新。",
  INTEGRITY_FAILED: "DSH 更新校验失败。",
  START_FAILED: "DSH 启动失败。",
};

/** Relay messages reuse two common HTTP codes. */
export const updateErrorCodes = Object.keys(relayErrors).filter(code => code !== "BUSY" && code !== "INVALID_REQUEST");

/** Keeps runtime errors consistent across the two authenticated browser origins. */
export function dshUpdateError(status: number, code: string) {
  return Response.json({ code, error: relayErrors[code] ?? "暂时无法完成 DSH 操作。" }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

/** Parses a bounded update confirmation without forwarding any caller-provided properties. */
export async function readDshUpdateRequest(request: Request): Promise<DshUpdateRequest | Response> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    return dshUpdateError(415, "INVALID_REQUEST");
  if (!request.body) return dshUpdateError(400, "INVALID_REQUEST");
  const reader = request.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1024) { await reader.cancel(); return dshUpdateError(413, "INVALID_REQUEST"); }
      chunks.push(value);
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isRecord(data) || Object.keys(data).length !== 4) return dshUpdateError(422, "INVALID_REQUEST");
    const { requestId, expectedInstanceId, expectedRunningSha256, expectedRecommendedSha256 } = data;
    if (!isUuid(requestId) || !isUuid(expectedInstanceId) || !optionalDigest(expectedRunningSha256) ||
        !isDigest(expectedRecommendedSha256)) return dshUpdateError(422, "INVALID_REQUEST");
    return { requestId, expectedInstanceId, expectedRunningSha256, expectedRecommendedSha256 };
  } catch { return dshUpdateError(400, "INVALID_REQUEST"); }
  finally { reader.releaseLock(); }
}

function operation(value: unknown): DshUpdateOperation | null {
  if (!isRecord(value)) return null;
  const { requestId, targetSha256, phase, errorCode } = value;
  if (!isUuid(requestId) || !isDigest(targetSha256) ||
      (phase !== "preparing" && phase !== "restarting" && phase !== "ready" && phase !== "failed") ||
      (errorCode !== null && (typeof errorCode !== "string" || !Object.hasOwn(relayErrors, errorCode)))) return null;
  return { requestId, targetSha256, phase, errorCode };
}

type RelayRequest = (path: string, method: string, timeout: number, body?: unknown) => Promise<Response>;

/** Projects an authenticated relay's status and dispatches only the currently deployed artifact. */
export async function serveDshUpdate({
  workspaceId, instanceId, release, confirm, relay, verify, onAccepted,
}: {
  workspaceId: string; instanceId: string; release: DshReleaseDescriptor; confirm?: DshUpdateRequest;
  relay: RelayRequest; verify: () => Promise<boolean>; onAccepted: () => void;
}) {
  try {
    if (confirm?.expectedInstanceId !== undefined && confirm.expectedInstanceId !== instanceId)
      return dshUpdateError(409, "INSTANCE_CHANGED");
    if (confirm && confirm.expectedRecommendedSha256 !== release.sha256) return dshUpdateError(409, "RELEASE_CHANGED");

    const response = await relay("/__mothership/diagnostic", "GET", 4000);
    if (!response.ok) return dshUpdateError(503, "RELAY_UNREACHABLE");
    const diagnostic: unknown = await response.json();
    if (!isRecord(diagnostic) || (diagnostic.dsh !== "ready" && diagnostic.dsh !== "starting" && diagnostic.dsh !== "failed"))
      return dshUpdateError(503, "RELAY_UNREACHABLE");

    const extension = diagnostic.extensionUpdate;
    const supported = isRecord(extension) && extension.api === 1;
    if (supported && (!optionalDigest(extension.runningSha256) || !optionalDigest(extension.selectedSha256) ||
        !Number.isSafeInteger(extension.bootstrapApi) || typeof extension.dshVersion !== "string" ||
        (extension.operation !== null && !operation(extension.operation)))) return dshUpdateError(503, "RELAY_UNREACHABLE");
    if (extension !== undefined && !supported && !isRecord(extension)) return dshUpdateError(503, "RELAY_UNREACHABLE");

    const runningSha256 = supported && isDigest(extension.runningSha256) ? extension.runningSha256 : null;
    const selectedSha256 = supported && isDigest(extension.selectedSha256) ? extension.selectedSha256 : null;
    const compatible = supported && extension.bootstrapApi === release.bootstrapApi && extension.dshVersion === release.dshVersion;
    const active = supported ? operation(extension.operation) : null;
    if (!await verify()) return dshUpdateError(401, "WORKSPACE_UNAVAILABLE");

    if (!confirm) {
      const status: DshUpdateStatus = {
        workspaceId, instanceId, dsh: diagnostic.dsh, capability: extension === undefined ? "legacy" : "supported",
        compatible, runningSha256, selectedSha256, recommendedSha256: release.sha256, operation: active,
        recoveryAllowed: compatible && diagnostic.dsh === "failed" && active?.phase !== "preparing" && active?.phase !== "restarting",
      };
      return Response.json(status, { headers: { "Cache-Control": "no-store" } });
    }

    if (!compatible) return dshUpdateError(409, extension === undefined ? "LEGACY_BASE" : "INCOMPATIBLE_BASE");
    // The relay validates expected running state and handles retries against the same operation ID.
    const submitted = await relay("/__mothership/dsh-update", "POST", 5000, { ...confirm, release });
    const result: unknown = await submitted.json().catch(() => null);
    if (submitted.status === 202) onAccepted();
    if (!await verify()) return dshUpdateError(401, "WORKSPACE_UNAVAILABLE");
    if (submitted.status === 202 && isRecord(result) && result.requestId === confirm.requestId && result.targetSha256 === release.sha256) {
      return Response.json({ requestId: confirm.requestId, targetSha256: release.sha256 }, { status: 202, headers: { "Cache-Control": "no-store" } });
    }
    if (submitted.status === 200) {
      const receipt = operation(result);
      if (receipt?.requestId === confirm.requestId && receipt.targetSha256 === release.sha256)
        return Response.json(receipt, { headers: { "Cache-Control": "no-store" } });
    }
    if (submitted.status === 409 && isRecord(result) && typeof result.code === "string" && Object.hasOwn(relayErrors, result.code))
      return dshUpdateError(409, result.code);
    return dshUpdateError(503, "RELAY_UNREACHABLE");
  } catch { return dshUpdateError(503, "RELAY_UNREACHABLE"); }
}
