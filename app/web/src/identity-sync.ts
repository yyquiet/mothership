import { isCancelledError, type QueryClient } from "@tanstack/react-query";

/** Serializes all identity reads through one cancellable query and retries superseded browser generations. */
export function createIdentitySynchronizer<T>(client: QueryClient, load: (signal: AbortSignal) => Promise<T>) {
  let revision = 0;
  let refreshing: Promise<T> | undefined;
  const query = { queryKey: ["me"], queryFn: ({ signal }: { signal: AbortSignal }) => load(signal), retry: false };
  async function readLatest(): Promise<T> {
    for (;;) {
      const started = revision;
      await client.cancelQueries({ queryKey: query.queryKey, exact: true });
      try {
        const value = await client.fetchQuery({ ...query, staleTime: 0 });
        if (started === revision) return value;
      } catch (error) {
        if (!isCancelledError(error) && started === revision) throw error;
      }
    }
  }
  return {
    query,
    refresh() {
      return refreshing ??= readLatest().finally(() => { refreshing = undefined; });
    },
    changed() {
      revision++;
      void client.cancelQueries({ queryKey: query.queryKey, exact: true }).then(() => {
        if (!refreshing) void client.invalidateQueries({ queryKey: query.queryKey, exact: true });
      });
    },
  };
}
