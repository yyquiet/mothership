import { trackResourceSnapshot } from "@mothership/ui";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";

/** Creates one account's disposable business cache while keeping authentication in its outer boundary. */
export function createAccountQueryClient(authentication: QueryClient) {
  const onError = (error: unknown, organizationQuery = false) => {
    if (error instanceof ApiError && error.status === 403) {
      void authentication.invalidateQueries({ queryKey: ["me"], exact: true });
      if (!organizationQuery) void client.invalidateQueries({ queryKey: ["organizations"], exact: true });
    }
    if (error instanceof ApiError && error.status === 401) void authentication.resetQueries({ queryKey: ["me"], exact: true });
    if (error instanceof ApiError && error.code === "ACCOUNT_CHANGED") void authentication.invalidateQueries({ queryKey: ["me"], exact: true });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } },
    queryCache: new QueryCache({
      onError: (error, query) => onError(error, query.queryKey[0] === "organizations"),
    }),
    mutationCache: new MutationCache({ onError: error => onError(error) }) });
  // Register before React subscribers so each cache notification sees the new access state.
  client.getQueryCache().subscribe(event => {
    if (event.type === "updated") trackResourceSnapshot(event.query, event.action);
  });
  return client;
}
