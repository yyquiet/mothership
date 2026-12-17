import { msg } from "../../locale.mjs";
import { createElement as h, useState } from "react";
import { Button } from "../view.mjs";
import { ResourceIcon } from "../../resources/view.mjs";

/** Actionable inspection guidance; failed clipboard access leaves selectable text instead of claiming success. */
export function AuthorDiagnostic({ value, busy, recheck, copyLabel = msg("copyDiagnosticsAndRepairInstructions") }) {
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  async function copy() {
    if (copying) return;
    setCopying(true);
    setCopied(false);
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(value.copyText);
      setCopied(true);
      setManual(false);
    } catch {
      setCopyFailed(true);
      setManual(true);
    } finally {
      setCopying(false);
    }
  }
  return h("section", { className: "mp-diagnostic", role: "alert", "aria-label": msg("submissionChecksFailed") },
    h("div", { className: "mp-diagnostic-title" }, h(ResourceIcon, { name: "info", size: 18 }), h("h3", null, value.title)),
    value.rule && h("div", { className: "mp-diagnostic-meta" }, h("span", null, msg("rule")), h("code", null, value.rule)),
    value.location && h("div", { className: "mp-diagnostic-meta" }, h("span", null, msg("location")), h("code", null, value.location)),
    h("p", null, value.reason),
    h("strong", { className: "mp-diagnostic-label" }, msg("suggestedFix")),
    h("ol", null, ...value.suggestions.map((text, index) => h("li", { key: index }, text))),
    h("div", { className: "mp-diagnostic-actions" },
      h(Button, { onClick: copy, disabled: copying }, copied ? msg("copied") : copyLabel),
      h(Button, { onClick: () => setManual(value => !value) }, manual ? msg("hideRepairInstructions") : msg("showRepairInstructions")),
      recheck && h(Button, { onClick: recheck, disabled: busy }, busy ? msg("checking3") : msg("recheck"))),
    copied && h("p", { className: "mp-help", role: "status" }, msg("copiedPasteIntoDSHToFixThe")),
    manual && h("label", { className: "mp-diagnostic-manual" },
      h("span", null, copyFailed ? msg("copyFailedSelectTheInstructionsBelowAnd") : msg("fullDiagnosticsAndRepairInstructionsSelectTo")),
      h("textarea", { readOnly: true, rows: 9, value: value.copyText, "aria-label": msg("diagnosticsAndRepairInstructionsForManualCopying"), onFocus: event => event.target.select() })),
  );
}
