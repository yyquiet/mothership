import { useT } from "@mothership/ui/i18n";
import { Alert } from "antd";
import type { PluginDefinition, PluginInspectionWarning } from "../contracts";

const labels = {
  dynamicImport: "plugins.inspectionDynamicImport",
  dynamicRequire: "plugins.inspectionDynamicRequire",
  optionalFallback: "plugins.inspectionOptionalFallback",
  missingExport: "plugins.inspectionMissingExport",
  invalidIcon: "plugins.inspectionInvalidIcon",
  invalidLocale: "plugins.inspectionInvalidLocale",
} as const satisfies Record<PluginInspectionWarning["rule"], string>;

/** Inspection findings are advisory and distinct from grant coverage. */
export function InspectionNotes({ definition }: { definition?: PluginDefinition }) {
  const t = useT();
  const warnings = definition?.inspectionWarnings;
  if (!warnings?.length) return null;
  return <Alert type="warning" showIcon title={t("plugins.inspectionNotice")} description={
    warnings.map(({ rule, file }) => Object.hasOwn(labels, rule) &&
      <div key={rule}>{t(labels[rule])} {file && <code>{file}</code>}</div>)
  }/>;
}
