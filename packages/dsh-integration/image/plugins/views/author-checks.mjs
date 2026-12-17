import { msg } from "../../locale.mjs";
import { createElement as h } from "react";
import { Button } from "../view.mjs";
import { AuthorTag } from "./author-steps.mjs";
import { authorSourceCheckState, authorSourceIsChecked, selectedAuthorComponents } from "./author-presentation.mjs";

/** Shows source and complete-context checks separately; interruption never becomes a successful check. */
export function AuthorCheckResults({ mode, sources, selection, existing, issues, busy, chosen, recheck }) {
  const ids = mode === "compose" ? Object.keys(selection) : existing ? [existing] : [];
  if (!ids.length && !issues.length) return null;
  const bundleIssue = issues.some(row => row.scope === "bundle");
  const entries = mode === "compose" ? selectedAuthorComponents(selection, sources) : (chosen?.components?.items ?? []).map(row => ({ ...row, projectId: existing }));
  const rows = entries.length ? entries : ids.map(projectId => ({ projectId }));
  return h("section", { className: "mp-author-checks", "aria-label": msg("submissionChecks") },
    h("div", { className: "mp-section-heading" }, h("h3", null, msg("checkResults")), h(Button, { link: true, disabled: busy || !ids.length, onClick: recheck }, msg("recheckAll"))),
    h("h4", null, msg("componentChecks")), h("div", { className: "mp-check-results" }, ...rows.map(row => {
      const id = row.projectId, source = sources[id] ?? (mode === "existing" && chosen ? chosen : undefined), state = authorSourceCheckState({ source: row.missing ? null : source, issue: issues.find(issue => issue.projectId === id), busy, checked: authorSourceIsChecked(chosen, id, row.id ? [row.id] : []) });
      return h("article", { key: JSON.stringify([id, row.id]), className: "mp-check-result" }, h("div", null, h("strong", null, row.name ?? source?.name ?? source?.packageName ?? id), h("p", { className: "mp-mono" }, (row.packageName ?? source?.packageName ?? id) + ((row.packageVersion ?? source?.packageVersion) ? " · v" + (row.packageVersion ?? source.packageVersion) : "")), h("p", null, id)), h(AuthorTag, { kind: state.kind }, state.label));
    })), h("h4", null, msg("bundleCompositionChecks")), h("div", { className: "mp-check-result" }, h("div", null, h("strong", null, chosen ? chosen.packageName + " · v" + chosen.packageVersion : msg("fullBundle")), h("p", null, chosen ? msg("distributionChecksPassedForThisCompositionPlatform") : bundleIssue ? msg("checksFailedForThisCompositionReviewThe") : busy ? msg("checkingTheFullPackageAndComponentLoading") : msg("afterBasicChecksVerifyTheFullPackage"))), h(AuthorTag, { kind: chosen ? "success" : bundleIssue ? "error" : "warning" }, chosen ? msg("passed") : bundleIssue ? msg("failed2") : busy ? msg("checking2") : msg("pending3"))),
    !!issues.length && h("p", { className: "mp-help" }, msg("onlyKnownIssuesAreShownMoreMay")));
}
