import { useQuery } from "@tanstack/react-query";
import type { WorkbenchItem } from "@mothership/workbenches/contracts";
import { ApiError, type RequestApi } from "./api";

export type Catalog = WorkbenchItem[];
export const catalogKey = (base: string) => ["workbenches", base] as const;
export const retryable = (error: unknown) => !(error instanceof ApiError) || error.status >= 500;

export function useWorkbenchCatalog(base: string, api: RequestApi, enabled: boolean) {
  return useQuery({
    queryKey: catalogKey(base), enabled,
    queryFn: async ({ signal }) => {
      try {
        return await api<Catalog | null>(base, "GET", undefined, signal);
      } catch (error) {
        // Deployments with local workbenches disabled do not mount the catalog.
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    refetchInterval: ({ state }) => {
      if (state.data === null || (state.error && !retryable(state.error))) return false;
      return state.data?.some(item => item.source === "local" &&
        (item.connectionState === "pending" || item.dshState === "starting")) ? 2500 : 10000;
    },
    retry: (count, error) => count < 2 && retryable(error),
  });
}

export { newRequestId as newWorkbenchRequestId } from "@mothership/api/client";

/** Adds the requested mutation key to the account-bound browser transport. */
export async function postWorkbench<T>(api: RequestApi, url: string, body: unknown, key: string, signal: AbortSignal): Promise<T> {
  return api<T>(url, "POST", body, signal, { "Idempotency-Key": key });
}
