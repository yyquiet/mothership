import { msg, displayLocale } from "../../locale.mjs";
import { comparePluginComponents } from "@mothership/plugins/components";
import { createElement as h } from "react";
import { formatPluginSize } from "../format.mjs";

/** Frozen native entries; declared defaults never imply observed runtime health. */
export function BundleContents({ definition }) {
  const contents = definition?.components;
  return h("section", { className: "mp-bundle-contents" }, h("div", { className: "mp-section-heading" },
    h("h3", null, contents?.complete ? msg("components2") + contents.items.length + msg("total2") : msg("componentsIncompleteInformation")), h("small", null, msg("frozenDeclaration"))),
    !contents && h("p", { className: "mp-help" }, msg("thisVersionHasNoComponentRecordsThe")),
    contents && !contents.complete && h("p", { className: "mp-help" }, msg("onlyRecognizedNativeEntriesAreShownThe")),
    !!contents?.items.length && h("div", { className: "mp-review-components" }, ...contents.items.map((row, i) => h("article", { key: row.id ?? i, className: "mp-review-component" },
      h("div", null, h("strong", null, row.name), h("p", { className: "mp-mono" }, row.moduleName),
        h("p", null, [row.id && msg("nativeID") + row.id, row.packageVersion && "v" + row.packageVersion].filter(Boolean).join(" · ")),
        h("p", { className: "mp-mono" }, [row.patch, row.entryFile].filter(Boolean).join(" · "))),
      h("span", { className: "mp-tag" }, row.defaultEnabled === null ? msg("conditional") : row.defaultEnabled ? msg("enabledByDefault") : msg("disabledByDefault"))))),
    contents?.complete && !contents.items.length && h("p", null, msg("thisBundleContainsConfigurationDeclarationsOnly")),
    h("small", { className: "mp-help" }, msg("defaultsComeFromThePackageActualStatus")));
}

/** Summarizes actual entry changes without interpreting missing historical metadata as an empty Bundle. */
export function BundleChanges({ before, after }) {
  const diff = comparePluginComponents(before, after);
  return h("section", { className: "mp-bundle-changes" }, h("h3", null, msg("componentChanges")), !diff.complete ? h("p", { className: "mp-help" }, msg("incompleteComponentInformationPreventsComparison")) : !diff.items.length ? h("p", { className: "mp-help" }, msg("noComponentChanges")) : h("div", { className: "mp-review-components" },
    ...diff.items.map(row => h("article", { key: row.id, className: "mp-review-component mp-change-" + row.kind }, h("div", null, h("strong", null, row.after?.name ?? row.before.name), h("p", null, row.changes.map(key => ({ module: msg("module"), version: msg("version2"), default: msg("defaultState"), config: msg("configuration") }[key])).join(displayLocale().startsWith("zh") ? "、" : ", ") || (row.kind === "removed" ? msg("removedFromTheNewVersion") : msg("includedInThisBundle"))), row.changes.includes("version") && h("p", null, "v" + row.before.packageVersion + " → v" + row.after.packageVersion)), h("span", { className: "mp-tag mp-tag-" + (row.kind === "removed" ? "warning" : row.kind === "added" ? "success" : "default") }, ({ added: msg("added"), removed: msg("removed"), changed: msg("changed") }[row.kind]))))));
}

/** Reuses the inspected/frozen archive facts in review and submission detail without fabricating absent legacy data. */
export function FrozenBundleDetails({ definition: value }) {
  if (!value) return null;
  return h("div", { className: "mp-frozen-details" },
    h("details", { className: "mp-disclosure" }, h("summary", null, msg("packageDetailsArchiveCompatibilityAndDigest")),
      h("dl", { className: "mp-install-facts" }, h("dt", null, msg(value.dshRangeInferred ? "inspectionTarget" : "dshCompatibility")), h("dd", null, value.dshRange ?? msg("notRecorded")), h("dt", null, msg("archiveSize")), h("dd", null, value.size === undefined ? msg("notRecorded") : formatPluginSize(value.size)), h("dt", null, "SHA-256"), h("dd", { className: "mp-hash" }, value.sha256 ?? msg("notRecorded"))), value.description && h("p", { className: "mp-help" }, value.description)),
    h("details", { className: "mp-disclosure" }, h("summary", null, msg("packageFiles") + (value.files?.length ?? msg("notRecorded"))), value.files ? h("ul", { className: "mp-files" }, ...value.files.map(file => h("li", { key: file.path }, h("code", null, file.path), h("small", null, formatPluginSize(file.size))))) : h("p", { className: "mp-help" }, msg("noFileListRecordedForThisVersion"))),
    h("details", { className: "mp-disclosure" }, h("summary", null, msg("bundledNpmDependencies") + (value.bundledDependencies?.length ?? msg("notRecorded"))),
      !value.bundledDependencies?.length && h("p", { className: "mp-help" }, value.bundledDependencies ? msg("noBundledNpmDependenciesComponentsAreListed") : msg("noDependencyListRecordedForThisVersion")),
      ...(value.bundledDependencies ?? []).map(row => h("article", { key: row.name, className: "mp-frozen-dependency" }, h("strong", { className: "mp-mono" }, row.name + "@" + row.version), h("p", { className: "mp-help" }, msg("license") + (row.license ?? msg("notDeclared"))), row.sha256 && h("p", { className: "mp-hash mp-help" }, "SHA-256: " + row.sha256)))),
    h("details", { className: "mp-disclosure" }, h("summary", null, msg("pinnedEnterpriseResources") + (value.dependencies?.length ?? msg("notRecorded"))),
      !value.dependencies?.length && h("p", { className: "mp-help" }, value.dependencies ? msg("noPinnedEnterpriseResourceReferences") : msg("noEnterpriseResourceReferencesRecordedForThis")),
      ...(value.dependencies ?? []).map(row => h("article", { key: row.kind + row.resourceId + row.versionId, className: "mp-frozen-dependency" }, h("strong", null, row.kind), h("p", { className: "mp-mono" }, msg("resource") + row.resourceId), h("p", { className: "mp-mono" }, msg("pinnedVersion") + row.versionId))), h("p", { className: "mp-help" }, msg("enterpriseResourcesRetainTheirOwnAccessChecks"))),
    !!value.composition?.length && h("details", { className: "mp-disclosure" }, h("summary", null, msg("frozenSources") + value.composition.length), ...value.composition.map(row => h("article", { key: row.projectId, className: "mp-frozen-dependency" }, h("strong", null, row.packageName + "@" + row.packageVersion), h("p", { className: "mp-mono" }, row.projectId), h("p", { className: "mp-help" }, msg("nativeComponents") + row.entryIds.join(displayLocale().startsWith("zh") ? "、" : ", ")), h("p", { className: "mp-hash mp-help" }, "SHA-256: " + row.sha256)))));
}
