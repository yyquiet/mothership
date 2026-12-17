import { createElement as h } from "react";
import { requestTrace } from "./api.mjs";
import { msg } from "./locale.mjs";

/** Render only validated identifiers and explicitly supported reasons, never exception or response text. */
export function failureDetails(failure, knownCode) {
  const requestId = requestTrace(failure?.requestId);
  if (!knownCode && !requestId) return null;
  return h("details", { style: { overflowWrap: "anywhere" } },
    h("summary", null, msg("errorDetails")),
    knownCode && h("div", null, msg("errorCode"), h("code", { dir: "ltr" }, knownCode)),
    requestId && h("div", null, msg("requestTrace"), h("code", { dir: "ltr" }, requestId)));
}

/** Stage-specific guidance wins over generic server errors. No server-supplied translation keys or options. */
export function failureText(error, fallback) {
  if (error?.invalid) return msg("invalidWorkspaceReply");
  if (error?.timeout || [408, 504].includes(error?.status)) return msg("workspaceTimeout");
  if (error?.status === 429) return msg("workspaceRateLimited");
  if (error?.status === 413) return msg("workspaceInputTooLarge");
  return msg(fallback);
}
