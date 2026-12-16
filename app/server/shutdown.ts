/** 受控重启与系统信号共用同一期限，避免不响应取消的任务或数据库请求阻止进程退出。 */
export function shutdownHandler(stop: () => Promise<void>, timeoutMs = 30_000) {
  let requested = false;
  return () => {
    if (requested) return;
    requested = true;
    const deadline = setTimeout(() => {
      console.error("控制台关闭超时，强制退出");
      process.exit(1);
    }, timeoutMs);
    void stop().then(() => {
      clearTimeout(deadline);
      process.exit(0);
    }, () => process.exit(1));
  };
}

/** Drains the app's work before closing the connections it owns. */
export async function finishAppShutdown(
  stopTasks: ReadonlyArray<() => Promise<unknown> | void>,
  closeStorage: () => void,
  closeDatabase: () => Promise<void>,
): Promise<void> {
  const stopped = await Promise.allSettled(stopTasks.map(async stop => stop()));
  const closed = await Promise.allSettled([
    Promise.resolve().then(closeStorage),
    Promise.resolve().then(closeDatabase),
  ]);
  const failure = [...stopped, ...closed].find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}
