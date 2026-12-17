import { msg } from "../../locale.mjs";
import { createElement as h } from "react";
import { pluginSourceNotices, sourceRepository } from "@mothership/plugins/source-code";
import { Button, pluginDate } from "../view.mjs";

/** Compact source states share the same independent semantics as the frozen detail. */
export function SourceCodeBadges({ source }) {
  return source ? h("span", { className: "mp-source-code-badges" }, ...pluginSourceNotices(source).map(row =>
    h("span", { key: row.state, className: "mp-tag mp-tag-" + row.kind, title: msg("git-" + row.state + "Detail") }, msg("git-" + row.state + "Label"))))
    : h("span", { className: "mp-tag mp-tag-default" }, msg("gitCheckPending"));
}

/** Author-only provenance remains separate from distribution results and cannot disable submission. */
export function SourceCodePanel({ sources = [], refreshing, refresh, frozen = false, error }) {
  return h("section", { className: "mp-source-code", "aria-label": msg("sourceCodeAndGit") },
    h("div", { className: "mp-section-heading" }, h("div", null, h("h3", null, msg("sourceCodeAndGit")),
      h("p", { className: "mp-help" }, frozen ? msg("recordedAtSubmissionNoLiveRemoteQuery") : msg("detectedAutomaticallyAndSavedWithThisSubmission"))),
    refresh && h(Button, { disabled: refreshing, onClick: refresh }, refreshing ? msg("readingGit") : msg("recheckGit"))),
    error && h("p", { className: "mp-help", role: "status" }, msg("couldNotReadGitInformationRetryOr")),
    !sources.length && h("p", { className: "mp-help" }, refreshing ? msg("loadingYouCanContinueWithoutWaitingFor") : msg("sourceInformationIsOptionalAndHasNot")),
    ...sources.map(source => {
      const repository = sourceRepository(source.repository), notices = pluginSourceNotices(source);
      const fields = [[msg("sourceRepository"), repository ? /^https?:/.test(repository)
        ? h("a", { href: repository, target: "_blank", rel: "noreferrer" }, repository, " ↗") : repository : msg("notDetected")],
        [msg("projectDirectory"), source.directory === "." ? msg("repositoryRoot") : source.directory || msg("notDetected")],
        [msg("currentCommit"), source.commit ? h("code", { title: source.commit }, source.commit.slice(0, 12)) : msg("notRecorded")],
        [msg("branchRemote"), [source.branch, source.remote].filter(Boolean).join(" · ") || msg("notDetected")],
        [msg("checked"), pluginDate(source.checkedAt, true)]];
      return h("article", { key: source.projectId, className: "mp-source-code-card" },
        h("div", { className: "mp-source-code-heading" }, h("strong", { className: "mp-mono" }, source.packageName), h(SourceCodeBadges, { source })),
        h("dl", { className: "mp-source-code-facts" }, ...fields.flatMap(([label, value]) => [
          h("dt", { key: label + ":label" }, label), h("dd", { key: label }, value)])),
        ...notices.filter(row => row.kind !== "success").map(row => h("p", { key: row.state, className: "mp-source-code-note" }, msg("git-" + row.state + "Detail"))));
    }),
    h("p", { className: "mp-help" }, msg("sourceDetailsHelpWithMaintenanceTheyDo")));
}
