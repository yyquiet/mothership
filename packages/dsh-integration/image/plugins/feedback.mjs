import { createElement as h } from "react";
import { msg } from "../locale.mjs";
import { failureDetails, failureText } from "../failure-view.mjs";
import { inspectionReasons, reasonKey, submissionReasons } from "./failures.mjs";

/** Only the market gateway and the authoring Host contribute reasons here. */
export function pluginFeedback(error, fallback, context) {
  const key = reasonKey(submissionReasons, error?.code) ?? reasonKey(inspectionReasons, error?.code);
  const summary = key ? msg(key) : failureText(error, fallback);
  const code = key && error.code;
  const wire = code && code.toUpperCase().replaceAll("-", "_");
  return h("div", null, summary, context, failureDetails(error, wire && wire === error.wireCode ? wire : code));
}
