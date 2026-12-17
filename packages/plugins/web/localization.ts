import { translate } from "@mothership/ui/i18n";
import type { PluginDefinition } from "../contracts";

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
