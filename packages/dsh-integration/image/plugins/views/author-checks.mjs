import { msg } from "../../locale.mjs";
import { createElement as h } from "react";
import { Button } from "../view.mjs";
import { AuthorTag } from "./author-steps.mjs";
import { authorSourceCheckState, authorSourceIsChecked, selectedAuthorComponents } from "./author-presentation.mjs";

const labels = {
  dynamicImport: "inspectionDynamicImport",
  dynamicRequire: "inspectionDynamicRequire",
  optionalFallback: "inspectionOptionalFallback",
  missingExport: "inspectionMissingExport",
  invalidIcon: "inspectionInvalidIcon",
  invalidLocale: "inspectionInvalidLocale",
};

function InspectionNotes({ warnings }) {
  if (!warnings?.length) return null;
  return h("div", { role: "status", className: "mp-inspection-notes" },
    h(AuthorTag, { kind: "warning" }, msg("inspectionNotice")),
    ...warnings.map(({ rule, file }) => Object.hasOwn(labels, rule) &&
      h("p", { key: rule }, msg(labels[rule]), file && h("code", null, file))));
}

/** Shows source and complete-context checks separately; interruption never becomes a successful check. */
export function AuthorCheckResults({ mode, projects = [], sources, selection, existing, issues, busy, chosen, recheck }) {
  const ids = mode === "compose" ? Object.keys(selection) : existing ? [existing] : [];
  if (!ids.length && !issues.length) return null;
  const bundleIssue = issues.some(row => row.scope === "bundle");
  const entries = mode === "compose" ? selectedAuthorComponents(selection, sources) : (chosen?.components?.items ?? []).map(row => ({ ...row, projectId: existing }));
  const rows = entries.length ? entries : ids.map(projectId => ({ projectId }));
  return h("section", { className: "mp-author-checks", "aria-label": msg("submissionChecks") },
    h("div", { className: "mp-section-heading" }, h("h3", null, msg("checkResults")), h(Button, { link: true, disabled: busy || !ids.length, onClick: recheck }, msg("recheckAll"))),
    h("h4", null, msg("componentChecks")), h("div", { className: "mp-check-results" }, ...rows.map(row => {
      const id = row.projectId, source = sources[id] ?? (mode === "existing" && chosen ? chosen : undefined), state = authorSourceCheckState({ source: row.missing ? null : source, issue: issues.find(issue => issue.projectId === id), busy, checked: authorSourceIsChecked(chosen, id, row.id ? [row.id] : []) });
      const project = projects.find(item => item.id === id);
      const title = row.name ?? source?.name ?? source?.packageName ?? project?.packageName ?? project?.label ?? id;
      const version = row.packageVersion ?? source?.packageVersion;
      return h("article", { key: JSON.stringify([id, row.id]), className: "mp-check-result" }, h("div", null, h("strong", null, title), version && h("p", { className: "mp-mono" }, (row.packageName ?? source?.packageName ?? title) + " · v" + version), title !== id && h("p", null, id)), h(AuthorTag, { kind: state.kind }, state.label));
    })), h("h4", null, msg("bundleCompositionChecks")), h("div", { className: "mp-check-result" }, h("div", null, h("strong", null, chosen ? chosen.packageName + " · v" + chosen.packageVersion : msg("fullBundle")), h("p", null, chosen ? msg("distributionChecksPassedForThisCompositionPlatform") : bundleIssue ? msg("checksFailedForThisCompositionReviewThe") : busy ? msg("checkingTheFullPackageAndComponentLoading") : msg("afterBasicChecksVerifyTheFullPackage"))), h(AuthorTag, { kind: chosen ? "success" : bundleIssue ? "error" : "warning" }, chosen ? msg("passed") : bundleIssue ? msg("failed2") : busy ? msg("checking2") : msg("pending3"))),
    h(InspectionNotes, { warnings: chosen?.inspectionWarnings }),
    !!issues.length && h("p", { className: "mp-help" }, msg("onlyKnownIssuesAreShownMoreMay")));
}
