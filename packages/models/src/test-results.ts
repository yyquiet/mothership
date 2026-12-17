import type { ModelTestResult } from "../contracts";
import { modelMessages } from "./errors";

const fixedFailures = {
  connection: ["MODEL_TEST_CONNECTION_FAILED", "MODEL_TEST_CLEANUP_FAILED", "MODEL_TEST_TIMEOUT",
    "MODEL_GATEWAY_UNCONFIGURED", "MODEL_CREDENTIAL_UNREADABLE"],
  completion: ["MODEL_TEST_COMPLETION_INVALID"],
  stream: ["MODEL_TEST_STREAM_FAILED"],
  usage: ["MODEL_TEST_USAGE_MISSING"],
  tools: ["MODEL_TEST_TOOL_CALL_INVALID"],
  toolResult: ["MODEL_TEST_TOOL_RESULT_INVALID"],
} as const;

type Check = ModelTestResult["checks"][number];

/** Only an observed HTTP error can supply upstreamStatus. Local timeouts have no provider status. */
export function rejectedProbe(upstreamStatus: number) {
  const details = { params: { upstreamStatus } };
  if (upstreamStatus === 401 || upstreamStatus === 403)
    return { code: "MODEL_TEST_AUTH_FAILED", details, message: `鉴权失败（${upstreamStatus}），请检查网关配置和上游 API Key。` };
  if (upstreamStatus === 429)
    return { code: "MODEL_TEST_RATE_LIMITED", details, message: "系统测试请求受限（429），请检查网关系统预算或上游限流后重试。" };
  if (upstreamStatus === 400 || upstreamStatus === 422)
    return { code: "MODEL_TEST_REJECTED", details, message: `请求被拒绝（${upstreamStatus}），请检查上游协议、模型 ID 和请求参数。` };
  if (upstreamStatus === 504)
    return { code: "MODEL_TEST_TIMEOUT", message: modelMessages.MODEL_TEST_TIMEOUT };
  return { code: "MODEL_TEST_UPSTREAM_FAILED", details, message: `模型网关返回错误（${upstreamStatus}），请检查服务状态后重试。` };
}

// Legacy JSONB contains only these platform-authored descriptions. Never infer a code from a message.
const testMessages = new Set<string>([
  ...Object.values(fixedFailures).flat().map(code => modelMessages[code]),
  ...Array.from({ length: 200 }, (_, i) => rejectedProbe(400 + i).message),
  "模型连接验证失败，请检查配置。",
]);
const safeMessages = new Set<string>([...testMessages, modelMessages.MODEL_SYNC_FAILED,
  modelMessages.MODEL_CLEANUP_PENDING, modelMessages.MODEL_QUOTA_BASELINE_MISMATCH]);

export function publicModelError(message: string | null) {
  return message && safeMessages.has(message) ? message : null;
}

function publicCheck({ id, status, message, code, details }: Check): Check {
  if (status !== "failed") return { id, status };
  const upstream = details?.params?.upstreamStatus;
  if (id === "connection" && typeof upstream === "number" && Number.isInteger(upstream) && upstream >= 400 && upstream <= 599) {
    const failure = rejectedProbe(upstream);
    if (failure.code === code) return { id, status, ...failure };
  }
  const known = fixedFailures[id].find(key => key === code);
  if (known) return { id, status, code: known, message: modelMessages[known] };
  return { id, status, message: message && testMessages.has(message) ? message : "模型连接验证失败，请检查配置。" };
}

/** Rebuild the public projection on both sides of persistence, including pre-code records. */
export function publicTestResult({ ok, checks, testedAt, cleanupFailure }: ModelTestResult): ModelTestResult {
  const items = Array.isArray(checks) ? checks : [];
  const valid = items.filter(check => check && typeof check.id === "string" && Object.hasOwn(fixedFailures, check.id) &&
    (check.status === "failed" || check.status === "passed" || check.status === "skipped"));
  const result: ModelTestResult = { ok: ok === true && !cleanupFailure && valid.length > 0 &&
    valid.length === items.length && valid.every(check => check.status === "passed"), testedAt, checks: valid.map(publicCheck) };
  if (cleanupFailure?.code === "MODEL_TEST_CLEANUP_FAILED")
    result.cleanupFailure = { code: cleanupFailure.code, message: modelMessages.MODEL_TEST_CLEANUP_FAILED };
  return result;
}

/** A partial JSONB record is never proof of a successful test. Do not invent a timestamp for it. */
export function storedTestResult(result: ModelTestResult | null) {
  if (!result || typeof result.ok !== "boolean" || typeof result.testedAt !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(result.testedAt) ||
      !Number.isFinite(Date.parse(result.testedAt))) return null;
  return publicTestResult(result);
}
