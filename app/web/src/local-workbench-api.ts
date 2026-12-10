import { useQuery } from "@tanstack/react-query";
import type { WorkbenchItem } from "@mothership/workbenches/contracts";
import { ApiError, type RequestApi } from "./api";

export type Catalog = { items: WorkbenchItem[] };
export const catalogKey = (base: string) => ["workbenches", base] as const;
export const retryable = (error: unknown) => !(error instanceof ApiError) || error.status >= 500;

export function useWorkbenchCatalog(base: string, api: RequestApi) {
  return useQuery({
    queryKey: catalogKey(base),
    queryFn: async ({ signal }) => {
      try {
        return await api<Catalog | null>(base, "GET", undefined, signal);
      } catch (error) {
        // Older deployments do not expose the local feature.
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    refetchInterval: ({ state }) => state.data === null ? false : state.data?.items.some(item =>
      item.source === "local" && (item.connectionState === "pending" || item.dshState === "starting")) ? 2500 : 10000,
    retry: (count, error) => count < 2 && retryable(error),
  });
}

/** Adds the requested mutation key to the account-bound browser transport. */
export async function postWorkbench<T>(api: RequestApi, url: string, body: unknown, key: string, signal: AbortSignal): Promise<T> {
  const response = await api.raw(url, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body), signal,
  });
  return response.json();
}
