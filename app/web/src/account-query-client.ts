import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";

/** Creates one account's disposable business cache while keeping authentication in its outer boundary. */
export function createAccountQueryClient(authentication: QueryClient) {
  const onError = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) void authentication.resetQueries({ queryKey: ["me"], exact: true });
    if (error instanceof ApiError && error.code === "ACCOUNT_CHANGED") void authentication.invalidateQueries({ queryKey: ["me"], exact: true });
  };
  return new QueryClient({ defaultOptions: { queries: { retry: false } },
    queryCache: new QueryCache({ onError }), mutationCache: new MutationCache({ onError }) });
}
