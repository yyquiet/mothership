import { useSyncExternalStore } from "react";

// Keep the UI independent of React Query. Resolve the same cache entry as useQuery.
type SnapshotClient = {
  defaultQueryOptions(options: { queryKey: readonly unknown[] }): { queryHash: string };
  getQueryCache(): {
    get(hash: string): { state: { error: Error | null } } | undefined;
    subscribe(listener: () => void): () => void;
  };
};

const deniedQueries = new WeakMap<object, Error>();

function isDenied(error: Error | null | undefined): error is Error & { status: 401 | 403 } {
  return !!error && typeof error === "object" && "status" in error && (error.status === 401 || error.status === 403);
}

/** Track committed reads for the lifetime of each Query, including while its page is unmounted. */
export function trackResourceSnapshot(query: object, action: { type: string; error?: Error; manual?: boolean }) {
  if (action.type === "error" && isDenied(action.error)) deniedQueries.set(query, action.error);
  // setQueryData dispatches a manual success. Cancellation can restore state without a read.
  if (action.type === "success" && !action.manual) deniedQueries.delete(query);
}

/** Read with the same key as useQuery. Recheck canMerge when a pending write completes. */
export function useResourceSnapshot<T>(result: { data: T | undefined; error: Error | null }, client: SnapshotClient, queryKey: readonly unknown[]) {
  const cache = client.getQueryCache();
  const { queryHash } = client.defaultQueryOptions({ queryKey });
  const query = cache.get(queryHash);
  // Observers run before the cache's updated event. Hide a denial immediately and
  // subscribe to its removal even when the next GET returns structurally equal data.
  const getDenial = () => query && deniedQueries.get(query);
  const denial = useSyncExternalStore(cache.subscribe, getDenial, getDenial);
  return {
    data: query && !denial && !isDenied(result.error) ? result.data : undefined,
    error: result.error ?? denial ?? null,
    canMerge: () => !!query && cache.get(queryHash) === query && !isDenied(query.state.error) && !deniedQueries.has(query),
  };
}
