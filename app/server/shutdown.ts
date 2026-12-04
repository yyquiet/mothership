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
