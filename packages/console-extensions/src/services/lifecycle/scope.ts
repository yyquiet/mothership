import type { RuntimeCleanup } from "../../../contracts";

type Resource = Exclude<RuntimeCleanup["failure"], "database" | undefined>;
type Release = { kind: Resource; run(): Promise<void>; pending?: Promise<void> };

/** 每次激活独占。注册方只交还本次注册的释放句柄，不按包名反查当前实例。 */
export class GenerationScope {
  readonly generation = crypto.randomUUID();
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly releases = new Set<Release>();

  own(kind: Resource, run: Release["run"]) {
    this.signal.throwIfAborted();
    const release = { kind, run };
    this.releases.add(release);
    return () => { this.releases.delete(release); };
  }

  /** 同步撤销入口，再并行等待。超时的释放仍在执行，重试只等待它，不能再启动一份。 */
  async retire(timeoutMs = 5500): Promise<Resource | undefined> {
    this.controller.abort();
    if (!this.releases.size) return;
    const work = Array.from(this.releases, release => {
      if (!release.pending) {
        release.pending = release.run().then(
          () => { this.releases.delete(release); },
          () => { release.pending = undefined; },
        );
      }
      return release.pending;
    });
    // Worker 在 5 秒处强制退出，额外留出回收进程及写入任务终态的时间。
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.all(work), new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
    } finally { clearTimeout(timer); }
    return this.releases.values().next().value?.kind;
  }
}
