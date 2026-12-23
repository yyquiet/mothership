import type { Run, Status } from "../../contracts";

// 每条原因只对应一种状态。处理器返回值和抛出的异常都不属于公开诊断。
const reasonStatus = {
  SCHEDULER_TASK_BUSY: "skipped",
  SCHEDULER_DEPENDENCY_BLOCKED: "skipped",
  SCHEDULER_CONCURRENCY_LIMIT: "skipped",
  SCHEDULER_CANCELLING: "cancelling",
  SCHEDULER_TIMEOUT_PENDING: "cancelling",
  SCHEDULER_CANCELLED: "cancelled",
  SCHEDULER_TIMEOUT: "timeout",
  SCHEDULER_FAILED: "failed",
  SCHEDULER_INTERRUPTED: "interrupted",
} as const satisfies Record<string, Status>;
type ReasonCode = keyof typeof reasonStatus;
export const schedulerErrorCodes = [
  ...Object.keys(reasonStatus) as ReasonCode[],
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
  return { status: reasonStatus[reasonCode], reasonCode };
}

export type RunResult = ReturnType<typeof outcome> | { status: "success"; reasonCode: null };

export function publicRun(row: Run): Run {
  const { status, reasonCode } = row;
  const expected = reasonCode && Object.hasOwn(reasonStatus, reasonCode) ? reasonStatus[reasonCode as ReasonCode] : undefined;
  return { ...row, reasonCode: expected === status ? reasonCode : null };
}
