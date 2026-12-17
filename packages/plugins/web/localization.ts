import { translate } from "@mothership/ui/i18n";
import type { PluginDefinition, PluginSubmission } from "../contracts";

/** The console declares its language on the document. Without one, use the browser preference. */
function consoleLanguage() {
  return (typeof document !== "undefined" && document.documentElement.lang) ||
    (typeof navigator !== "undefined" && navigator.language) || "en";
}

/** Resolve each field independently so a translated title does not hide the English description. */
export function pluginDisplayFields(definition: PluginDefinition, language = consoleLanguage()) {
  const { localized } = definition;
  const primary = language.toLowerCase().split(/[-_]/)[0];
  const active = localized?.[primary];
  return {
    title: active?.title ?? localized?.en?.title,
    description: active?.description ?? localized?.en?.description ?? definition.description,
  };
}

export function pluginComponentCount(value: PluginDefinition["components"]) {
  if (!value) return translate("common.unknown");
  return translate(value.complete ? "plugins.inventoryCount" : "plugins.identifiedCount", { count: value.items.length });
}

/** Format fresh advisory data at render time. Historical descriptions remain verbatim. */
export function pluginWarnings(preview?: Pick<PluginSubmission, "dependencyWarnings" | "dependencyGaps">) {
  return preview?.dependencyWarnings?.map((message, index) => {
    const gap = preview.dependencyGaps?.[index];
    if (!gap) return message;
    const dependency = "kind" in gap
      ? ({ agent: "Agent", skill: "Skill", mcp: "MCP", knowledge: translate("common.knowledgeBases") }[gap.kind] + " (" + gap.versionId + ")")
      : gap.name + " · v" + gap.number;
    return translate("plugins.dependencyGrantGap", { dependency });
  });
}
