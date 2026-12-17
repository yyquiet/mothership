import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Empty, Space, Table, Tag, Typography } from "antd";
import type { PluginComponent, PluginComponents, PluginDefinition } from "../contracts";
import { comparePluginComponents } from "../components";
import { pluginComponentCount } from "./localization";

const defaultState = (enabled: boolean | null) => enabled === null ? translate("plugins.conditional") : enabled ? translate("plugins.onByDefault") : translate("plugins.offByDefault");

/** Frozen inventory, distinct from npm dependencies and workspace observations. */
export function PluginComponentsView({ definition, onFile, title = translate("plugins.components") }: {
  definition: PluginDefinition; onFile?: (path: string) => void; title?: string;
}) {
  const t = useT();
  const inventory = definition.components;
  return <section aria-label={title} className="plugin-components">
    <div className="plugin-section-heading"><Typography.Title level={5}>{title}</Typography.Title><Tag>{pluginComponentCount(inventory)}</Tag></div>
    {!inventory ? <Alert type="warning" showIcon title={t("plugins.noComponentInventoryForThisVersion")}
      description={t("plugins.fullInventoryAndComparisonUnavailableYou")}/> : <>
      {!inventory.complete && <Alert type="warning" showIcon title={t("plugins.incompleteInventory")} description={t("plugins.onlyRecognizedEntriesAppearTotalUnknown")}/>}
      {inventory.complete && inventory.items.some(row => !row.id) && <Alert type="info" showIcon title={t("plugins.inventoryAvailableEntryComparisonUnavailable")} description={t("plugins.someNativeEntriesLackStableIds")}/>}
      <Typography.Text type="secondary">v{definition.packageVersion} · {pluginComponentCount(inventory)}{t("plugins.componentsFrozenContent")}</Typography.Text>
      <p className="plugin-scroll-hint ms-cell-note">{t("plugins.scrollHorizontallyToSeeVersionsAnd")}</p>
      <Table<PluginComponent> size="small" className="plugin-component-table" rowKey={(_, index) => String(index)}
        dataSource={inventory.items} pagination={false} tableLayout="fixed" scroll={{ x: onFile ? 920 : 780 }}
        locale={{ emptyText: <Empty description={inventory.complete ? t("plugins.configurationOnly") : t("plugins.noRecognizedComponents")}/> }}
        columns={[
          { title: t("plugins.componentNativeEntryId"), width: 230, render: (_, row) => <div className="plugin-table-identity"><strong>{row.name}</strong><small className="ms-cell-note plugin-mono">{row.id ?? t("plugins.noDeclaredId")}</small></div> },
          { title: t("plugins.modulePackage"), width: 250, render: (_, row) => <span className="plugin-mono plugin-break">{row.moduleName}</span> },
          { title: t("plugins.bundledVersion"), width: 160, render: (_, row) => row.packageVersion ? <span className="plugin-mono">v{row.packageVersion}</span> : <Typography.Text type="secondary">{t("plugins.imageProvidedOrUnknown")}</Typography.Text> },
          { title: t("plugins.defaultState"), width: 140, render: (_, row) => <Tag>{defaultState(row.defaultEnabled)}</Tag> },
          ...(onFile ? [{ title: t("common.actions"), width: 140, fixed: "right" as const, render: (_: unknown, row: PluginComponent) => <Space size={8} wrap>
            <Button type="link" onClick={() => onFile(row.entryFile ?? row.patch)}>{t("common.viewFiles")}</Button>
            {row.entryFile && <Button type="link" onClick={() => onFile(row.patch)}>{t("plugins.viewDeclaration")}</Button>}
          </Space> }] : []),
        ]}/>
    </>}
    <Typography.Paragraph type="secondary" className="plugin-inventory-note">{t("plugins.defaultsComeFromThisPackageWorkspace")}</Typography.Paragraph>
  </section>;
}

/** Compares entry identities only when both frozen inventories are complete. */
export function PluginComponentDiff({ previous, next }: { previous: PluginComponents | undefined; next: PluginComponents | undefined }) {
  const t = useT();
  const diff = comparePluginComponents(previous, next);
  const labels = { module: t("plugins.moduleChanges"), version: t("plugins.versionChanges"), default: t("plugins.defaultActivationChanges"), config: t("plugins.configurationChanges") };
  return <section aria-label={t("plugins.componentDiff")} className="plugin-component-diff"><Typography.Title level={5}>{t("plugins.componentChanges")}</Typography.Title>
    {!diff.complete ? <Alert type="warning" showIcon title={t("plugins.componentComparisonUnavailable")} description={t("plugins.inventoryIncompleteOrStableIdsMissing")}/> : <>
      <div className="plugin-diff-metrics">{([ ["added", t("common.added")], ["removed", t("common.remove")], ["changed", t("plugins.propertiesChanged")] ] as const).map(([kind, label]) =>
        <div key={kind}><Typography.Text type="secondary">{label}</Typography.Text><strong>{diff.items.filter(row => row.kind === kind).length}</strong></div>)}</div>
      {!diff.items.length ? <Typography.Text type="secondary">{t("plugins.componentDeclarationsUnchanged")}</Typography.Text> : <div className="ms-resource-references">
        {diff.items.map(row => <article key={row.id} className="ms-resource-reference">
          <Space wrap><Tag color={row.kind === "added" ? "success" : row.kind === "removed" ? "error" : "warning"}>{ { added: t("common.added"), removed: t("common.remove"), changed: t("plugins.changes") }[row.kind]}</Tag>
            <strong>{row.after?.name ?? row.before?.name}</strong><Typography.Text code>{row.id}</Typography.Text></Space>
          {row.kind !== "changed" && <div className="ms-cell-note plugin-break">{(row.after ?? row.before)?.moduleName} · v{(row.after ?? row.before)?.packageVersion ?? t("common.unknown")} · {defaultState((row.after ?? row.before)?.defaultEnabled ?? null)}</div>}
          {row.changes.map(change => <div key={change} className="plugin-break">{labels[change]}{change === "version" ? `${t("common.colon")}${row.before?.packageVersion ?? t("common.unknown")} → ${row.after?.packageVersion ?? t("common.unknown")}`
            : change === "module" ? `${t("common.colon")}${row.before?.moduleName} → ${row.after?.moduleName}`
              : change === "default" ? `${t("common.colon")}${defaultState(row.before?.defaultEnabled ?? null)} → ${defaultState(row.after?.defaultEnabled ?? null)}` : ""}</div>)}
        </article>)}
      </div>}
    </>}
  </section>;
}
