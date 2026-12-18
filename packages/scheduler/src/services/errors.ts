import type { Run, Status } from "../../contracts";

// 每条原因只对应一种状态。处理器返回值和抛出的异常都不属于公开诊断。
const reasons = {
  SCHEDULER_TASK_BUSY: ["skipped", "同一任务正在执行"],
  SCHEDULER_CONCURRENCY_LIMIT: ["skipped", "并发任务已达上限"],
  SCHEDULER_CANCELLING: ["cancelling", "等待退出"],
  SCHEDULER_TIMEOUT_PENDING: ["cancelling", "已超时，等待退出"],
  SCHEDULER_CANCELLED: ["cancelled", "已取消"],
  SCHEDULER_TIMEOUT: ["timeout", "超过执行时限"],
  SCHEDULER_FAILED: ["failed", "任务执行失败，请检查配置与授权"],
  SCHEDULER_INTERRUPTED: ["interrupted", "服务中断，未自动重试"],
} as const satisfies Record<string, readonly [Status, string]>;
type ReasonCode = keyof typeof reasons;
export const schedulerErrorCodes = [
  ...Object.keys(reasons) as ReasonCode[],
  "SCHEDULER_CLOSING", "SCHEDULER_RUN_ENDED", "SCHEDULER_TASK_CHANGED", "SCHEDULER_INVALID_CRON",
  "SCHEDULER_INVALID_TIMEOUT", "SCHEDULER_DUPLICATE_SOURCE", "SCHEDULER_INVALID_INPUT", "SCHEDULER_REGISTRATION_FAILED",
] as const;

export class SchedulerError extends Error {
  constructor(readonly status: number, message: string,
    readonly code: typeof schedulerErrorCodes[number] | "UNAUTHENTICATED" | "PERMISSION_DENIED" | "INVALID_ORIGIN") {
    super(message);
  }
}

export const invalidTimeout = () => new SchedulerError(422, "超时时间应为 1 至 3600 秒", "SCHEDULER_INVALID_TIMEOUT");

export function outcome(reasonCode: ReasonCode) {
  const [status, reason] = reasons[reasonCode];
  return { status, reason, reasonCode };
}

export type RunResult = ReturnType<typeof outcome> | { status: "success"; reason: null; reasonCode: null };

// 历史旧记录（2b2da1d）无 reason_code，保留安全原文；有 reason_code 时仅校验其与 status 一致，不与中文文案耦合。
export function publicRun(row: Run): Run {
  const { status, reason, reasonCode } = row;
  const known = reasonCode && Object.hasOwn(reasons, reasonCode) ? reasons[reasonCode as ReasonCode] : undefined;
  const safe = Object.values(reasons).some(([state, text]) => status === state && reason === text);
  return { ...row, reason: safe ? reason : null, reasonCode: known && known[0] === status ? reasonCode : null };
}
