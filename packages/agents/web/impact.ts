import type { QueryObserverResult } from "@tanstack/react-query";

/** A destructive action needs a successful preview for this proposal, including after a refetch. */
export function canConfirmAgentImpact(
  required: boolean,
  query: Pick<QueryObserverResult, "isSuccess" | "fetchStatus">,
) {
  return !required || (query.isSuccess && query.fetchStatus === "idle");
}
