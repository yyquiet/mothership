import { Alert, Button, Empty, Space, Table, Tag, Typography } from "antd";
import type { PluginComponent, PluginComponents, PluginDefinition } from "../contracts";
import { comparePluginComponents, pluginComponentCount } from "../components";

const defaultState = (enabled: boolean | null) => enabled === null ? "条件启停" : enabled ? "默认开启" : "默认停用";

/** Frozen inventory, distinct from npm dependencies and workspace observations. */
export function PluginComponentsView({ definition, onFile, title = "包含组件" }: {
  definition: PluginDefinition; onFile?: (path: string) => void; title?: string;
}) {
  const inventory = definition.components;
  return <section aria-label={title} className="plugin-components">
    <div className="plugin-section-heading"><Typography.Title level={5}>{title}</Typography.Title><Tag>{pluginComponentCount(inventory)}</Tag></div>
    {!inventory ? <Alert type="warning" showIcon title="此版本未记录组件信息"
      description="无法确定完整组成或比较组件变化，仍可查看此版本的原始包内文件。"/> : <>
      {!inventory.complete && <Alert type="warning" showIcon title="组件信息不完整" description="仅显示已识别条目，无法确定完整数量。仍可查看原始包内文件。"/>}
      {inventory.complete && inventory.items.some(row => !row.id) && <Alert type="info" showIcon title="可查看清单，无法比较条目变化" description="此版本的部分原生条目未声明可用于比较的稳定 ID。"/>}
      <Typography.Text type="secondary">v{definition.packageVersion} · {pluginComponentCount(inventory)}组件 · 冻结内容</Typography.Text>
      <p className="plugin-scroll-hint ms-cell-note">表格可左右滑动，查看版本与默认状态。</p>
      <Table<PluginComponent> size="small" className="plugin-component-table" rowKey={(_, index) => String(index)}
        dataSource={inventory.items} pagination={false} tableLayout="fixed" scroll={{ x: onFile ? 920 : 780 }}
        locale={{ emptyText: <Empty description={inventory.complete ? "此 Bundle 仅含配置声明" : "未识别到可展示的组件"}/> }}
        columns={[
          { title: "组件 / 原生条目 ID", width: 230, render: (_, row) => <div className="plugin-table-identity"><strong>{row.name}</strong><small className="ms-cell-note plugin-mono">{row.id ?? "未声明 ID"}</small></div> },
          { title: "模块包名", width: 250, render: (_, row) => <span className="plugin-mono plugin-break">{row.moduleName}</span> },
          { title: "随包版本", width: 160, render: (_, row) => row.packageVersion ? <span className="plugin-mono">v{row.packageVersion}</span> : <Typography.Text type="secondary">镜像提供或版本未知</Typography.Text> },
          { title: "默认状态", width: 140, render: (_, row) => <Tag>{defaultState(row.defaultEnabled)}</Tag> },
          ...(onFile ? [{ title: "操作", width: 140, fixed: "right" as const, render: (_: unknown, row: PluginComponent) => <Space size={8} wrap>
            <Button type="link" onClick={() => onFile(row.entryFile ?? row.patch)}>查看文件</Button>
            {row.entryFile && <Button type="link" onClick={() => onFile(row.patch)}>查看声明</Button>}
          </Space> }] : []),
        ]}/>
    </>}
    <Typography.Paragraph type="secondary" className="plugin-inventory-note">默认状态来自此版本的包内声明，实际状态以工作台回执为准。审核、授权与安装作用于整个 Bundle。</Typography.Paragraph>
  </section>;
}

/** Compares entry identities only when both frozen inventories are complete. */
export function PluginComponentDiff({ previous, next }: { previous: PluginComponents | undefined; next: PluginComponents | undefined }) {
  const diff = comparePluginComponents(previous, next);
  const labels = { module: "模块变化", version: "版本变化", default: "默认启停变化", config: "配置变化" };
  return <section aria-label="组件差异" className="plugin-component-diff"><Typography.Title level={5}>组件变化</Typography.Title>
    {!diff.complete ? <Alert type="warning" showIcon title="无法比较组件变化" description="历史或本次组件信息不完整，或未声明稳定条目 ID。仍可比较下方已有文件。"/> : <>
      <div className="plugin-diff-metrics">{([ ["added", "新增"], ["removed", "移除"], ["changed", "属性变化"] ] as const).map(([kind, label]) =>
        <div key={kind}><Typography.Text type="secondary">{label}</Typography.Text><strong>{diff.items.filter(row => row.kind === kind).length}</strong></div>)}</div>
      {!diff.items.length ? <Typography.Text type="secondary">组件声明无变化。</Typography.Text> : <div className="ms-resource-references">
        {diff.items.map(row => <article key={row.id} className="ms-resource-reference">
          <Space wrap><Tag color={row.kind === "added" ? "success" : row.kind === "removed" ? "error" : "warning"}>{ { added: "新增", removed: "移除", changed: "变更" }[row.kind]}</Tag>
            <strong>{row.after?.name ?? row.before?.name}</strong><Typography.Text code>{row.id}</Typography.Text></Space>
          {row.kind !== "changed" && <div className="ms-cell-note plugin-break">{(row.after ?? row.before)?.moduleName} · v{(row.after ?? row.before)?.packageVersion ?? "未知"} · {defaultState((row.after ?? row.before)?.defaultEnabled ?? null)}</div>}
          {row.changes.map(change => <div key={change} className="plugin-break">{labels[change]}{change === "version" ? `：${row.before?.packageVersion ?? "未知"} → ${row.after?.packageVersion ?? "未知"}`
            : change === "module" ? `：${row.before?.moduleName} → ${row.after?.moduleName}`
              : change === "default" ? `：${defaultState(row.before?.defaultEnabled ?? null)} → ${defaultState(row.after?.defaultEnabled ?? null)}` : ""}</div>)}
        </article>)}
      </div>}
    </>}
  </section>;
}
