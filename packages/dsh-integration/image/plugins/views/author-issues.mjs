import guidance from "../../locales/diagnostics-en.json" with { type: "json" };
import { msg, displayLocale } from "../../locale.mjs";
import { publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { createElement as h } from "react";
import { describePluginDiagnostic, publicCompositionIssues } from "@mothership/plugins/diagnostics";
import { AuthorDiagnostic } from "./author-diagnostic.mjs";

const errors = {
  get "unsafe-file"() { return msg("linksSpecialFilesOrOversizedFilesFound"); },
  get "unknown-project"() { return msg("cannotReadSourceCheckThatTheProject"); },
  get "source-changed"() { return msg("projectFilesChangedCheckAgain"); },
  get "pack-failed"() { return msg("cannotCreatePackageCheckThePublishSettings"); },
  get "sensitive-file"() { return msg("removeSecretConfigurationFromTheProjectAnd"); },
  get "missing-entry"() { return msg("buildEntryMissingBuildTheProjectIn"); },
  get "install-script"() { return msg("installScriptsAreRequiredProvideAPrebuilt"); },
  get "open-dependency"() { return msg("runtimeDependenciesOrModuleLoadingFailedDistribution"); },
  get "dsh-version"() { return msg("declareAnEnginesDshRangeThatIncludes"); },
  get reserved() { return msg("packageNameOrConfigurationEntryReservedBy"); },
  get manifest() { return msg("invalidNativeBundleDeclarationOrDependencyList"); },
  get "archive-limit"() { return msg("projectExceedsTheArchiveInspectionLimit"); },
};

/** Keeps source ownership in every copyable diagnosis, including failures without a detailed inspector rule. */
export function authorIssueDescription(issue, bundle = {}) {
  const diagnostic = describePluginDiagnostic(issue);
  const translated = diagnostic && !displayLocale().startsWith("zh") && guidance[diagnostic.rule];
  // Only reuse the sanitized location, rule and reference from the public diagnostic.
  const info = translated ? {
    ...diagnostic, title: translated[0], reason: translated[1] + (diagnostic.reference ? " Reference: " + diagnostic.reference : ""),
    suggestions: translated.slice(2), copyText: undefined,
  } : diagnostic ?? { title: msg("distributionCheckFailed"), reason: errors[issue.code] ?? msg("operationIncompleteRecheckTheSource"), suggestions: [msg("fixAndBuildTheSourceProjectThen")] };
  const location = info.location ?? publicPluginLocation(issue.location);
  const source = bundle.sources?.[issue.projectId];
  const packageName = issue.packageName ?? source?.packageName ?? (issue.projectId?.startsWith("installed/") ? issue.projectId.slice(10) : undefined);
  const context = [(bundle.name || bundle.packageName) && msg("bundleTarget") + [bundle.name, bundle.packageName && bundle.packageName + (bundle.packageVersion ? "@" + bundle.packageVersion : "")].filter(Boolean).join(" · "),
    issue.scope === "source" ? msg("checkScopeSourceProject") : msg("checkScopeFullBundle"),
    source?.components?.items.length && msg("component") + source.components.items.map(row => row.name).join(displayLocale().startsWith("zh") ? "、" : ", "),
    packageName && msg("pluginPackage") + packageName,
    issue.projectId && msg("project") + (source?.name ?? packageName ?? issue.projectId), issue.projectId && msg("projectID") + issue.projectId,
    (issue.packageVersion ?? source?.packageVersion) && msg("version") + (issue.packageVersion ?? source.packageVersion),
    issue.relatedProjects?.length && msg("relatedSources") + issue.relatedProjects.join(displayLocale().startsWith("zh") ? "、" : ", ")].filter(Boolean);
  if (issue.scope === "source" && packageName)
    context.push(msg("findThePluginWhosePackageJsonName"));
  else if (issue.scope === "source") context.push(msg("verifyThePackageJsonNameInThe"));
  return { ...info, location, copyText: [...context, "", info.copyText ?? [msg("mothershipPluginSubmissionRepairInstructions"), msg("issue") + info.title,
    ...(info.rule ? [msg("rule") + ": " + info.rule] : [msg("errorCode") + issue.code]), ...(location ? [msg("location2") + location] : []), msg("cause") + info.reason, msg("suggestedFix2"),
    ...info.suggestions.map((text, index) => (index + 1) + ". " + text)].join("\n")].join("\n") };
}

/** Reuses individual copy/recheck and manual clipboard fallback; aggregate copying includes every scoped diagnosis. */
export function AuthorIssues({ issues, busy, recheck, context }) {
  const safe = publicCompositionIssues(issues), values = safe.map(issue => authorIssueDescription(issue, context));
  if (values.length === 1) return h("div", { className: "mp-issues" },
    h("strong", { key: "source:" + (safe[0].projectId ?? "bundle") }, safe[0].projectId ?? msg("fullBundle")),
    h(AuthorDiagnostic, { key: "issue:" + JSON.stringify(safe[0]), value: values[0], busy, copyLabel: msg("copyAllInstructions"), recheck: () => recheck(safe[0].projectId) }));
  return h("div", { className: "mp-issues" },
    values.length > 0 && h(AuthorDiagnostic, { key: "aggregate:" + JSON.stringify(safe), busy, copyLabel: msg("copyAllInstructions"), value: {
      title: msg("issuesFound") + values.length + msg("total"), reason: msg("fixTheListedSourcesThenRecheckThe"), suggestions: [msg("copyAllRepairInstructionsAtOnceOr")],
      copyText: values.map(row => row.copyText).join("\n\n────────\n\n"),
    }, recheck: () => recheck() }),
    ...values.map((value, index) => h("div", { key: "issue:" + index + ":" + JSON.stringify(safe[index]) }, h("strong", null, safe[index].projectId ?? msg("fullBundle")), h(AuthorDiagnostic, { value, busy, recheck: () => recheck(safe[index].projectId) }))));
}
