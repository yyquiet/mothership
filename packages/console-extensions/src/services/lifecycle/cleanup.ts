import { runtimeCleanupErrors, type RuntimeCleanup } from "../../../contracts";
import type { installations } from "../../repositories/installations";
import { ExtensionError } from "../../types";
import type { GenerationScope } from "./scope";
import { workerReleased } from "../worker/lock";

type Job = {
  id: string;
  revision: number;
  state: RuntimeCleanup;
  scope?: GenerationScope;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
};

/** 停用事务先留下待清理标记。进程重启后不重建旧 Worker，只对账未完成的宿主回执。 */
export function runtimeCleanup(repo: Pick<ReturnType<typeof installations>, "recordCleanup">, delays = [5000, 30000, 60000]) {
  const jobs = new Map<string, Job>();
  let closed = false;

  function schedule(job: Job) {
    const { nextRetryAt } = job.state;
    if (!closed && nextRetryAt !== undefined) {
      job.timer = setTimeout(() => void run(job, "automatic"), Math.max(0, nextRetryAt - Date.now()));
    }
  }

  async function attempt(job: Job, mode: "initial" | "automatic" | "manual", actorId?: string) {
    const { id, revision } = job;
    const retries = job.state.retries + Number(mode === "automatic");
    job.state = { retries };
    let failure: RuntimeCleanup["failure"];
    try {
      // 先记账再重试，避免反复重启把三次额度重置。手动重试不补回已用额度。
      if (mode !== "initial") await repo.recordCleanup(id, revision, job.state, actorId);
      if (job.scope) failure = await job.scope.retire();
      else if (!workerReleased(id)) failure = "worker";
      if (!failure) {
        await repo.recordCleanup(id, revision, null);
        jobs.delete(id);
        return;
      }
    } catch (error) {
      if (error instanceof ExtensionError && error.status === 409) {
        jobs.delete(id);
        return;
      }
      failure = "database";
    }
    const failedAt = Date.now();
    const delay = delays[retries];
    job.state = { retries, failure, failedAt, nextRetryAt: delay === undefined ? undefined : failedAt + delay };
    try { await repo.recordCleanup(id, revision, job.state); }
    catch {
      // 初始停用标记仍在库内。管理页使用内存进度，不因写回失败而错误放行。
      console.warn("扩展运行清理状态写入失败", id, revision);
    }
    schedule(job);
  }

  function run(job: Job, mode: "initial" | "automatic" | "manual", actorId?: string) {
    if (job.running) return job.running;
    clearTimeout(job.timer);
    job.running = attempt(job, mode, actorId).finally(() => { job.running = undefined; });
    return job.running;
  }

  return {
    start(id: string, revision: number, state: RuntimeCleanup, scope?: GenerationScope) {
      if (closed || jobs.has(id)) return;
      const job: Job = { id, revision, state, scope };
      jobs.set(id, job);
      if (state.failure) schedule(job);
      else void run(job, "initial");
    },
    status(id: string) { return jobs.get(id)?.state; },
    async retry(id: string, revision: number, actorId: string) {
      const job = jobs.get(id);
      if (closed || !job || job.revision !== revision || (!job.running && !job.state.failure))
        throw new ExtensionError(409, "Cleanup state changed. Refresh and retry.", "EXTENSION_STATE_CHANGED");
      await run(job, "manual", actorId);
      const failure = job.state.failure;
      return { id, revision, pending: jobs.has(id), ...(failure && { code: runtimeCleanupErrors[failure] }) };
    },
    async close() {
      closed = true;
      await Promise.all(Array.from(jobs.values(), job => {
        clearTimeout(job.timer);
        return job.running;
      }));
      jobs.clear();
    },
  };
}
