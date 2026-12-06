import { Button, Empty, Space, Tag, Typography } from "antd";
import type { PluginComponents, PluginDefinition } from "../contracts";
import { comparePluginComponents, pluginComponentCount } from "../components";

/** Frozen inventory, distinct from npm dependencies and workspace observations. */
export function PluginComponentsView({ definition, onFile }: { definition: PluginDefinition; onFile?: (path: string) => void }) {
  const inventory = definition.components;
  return <section aria-label="包含组件">
    <Typography.Title level={5}>包含组件 · {pluginComponentCount(inventory)}</Typography.Title>
    {!inventory ? <Typography.Text type="secondary">此历史版本未记录组件信息，数量未知。</Typography.Text> : <>
      {!inventory.complete && <p>仅显示已识别条目，无法确定完整数量。</p>}
      <div className="ms-resource-references">{inventory.items.map((row, index) => <article className="ms-resource-reference" key={row.id ?? index}>
        <Space wrap><Typography.Text strong>{row.name}</Typography.Text><Tag>{row.defaultEnabled === null ? "条件启停" : row.defaultEnabled ? "默认开启" : "默认关闭"}</Tag></Space>
        <div className="ms-cell-note plugin-break">原生条目 · {row.id ?? "未声明 ID"}</div>
        <div className="plugin-break"><Typography.Text code>{row.moduleName}</Typography.Text> {row.packageVersion ? `v${row.packageVersion}` : "镜像提供或版本未知"}</div>
        <Space wrap>{onFile && <Button type="link" onClick={() => onFile(row.patch)}>查看声明</Button>}
          {onFile && row.entryFile && <Button type="link" onClick={() => onFile(row.entryFile!)}>查看入口</Button>}</Space>
      </article>)}</div>
      {inventory.complete && !inventory.items.length && <Empty description="此 Bundle 仅含配置声明"/>}
    </>}
    <p className="ms-cell-note">默认状态来自此版本的包内声明，实际状态以工作台回执为准。审核、授权与安装作用于整个 Bundle。</p>
  </section>;
}

/** Compares entry identities only when both frozen inventories are complete. */
export function PluginComponentDiff({ previous, next }: { previous: PluginComponents | undefined; next: PluginComponents | undefined }) {
  const diff = comparePluginComponents(previous, next);
  const labels = { module: "模块变化", version: "版本变化", default: "默认启停变化", config: "配置变化" };
  return <section aria-label="组件差异"><Typography.Title level={5}>组件差异</Typography.Title>
    {!diff.complete ? <Typography.Text type="secondary">历史或本次组件信息不完整，无法比较组件增删。</Typography.Text> :
      !diff.items.length ? <Typography.Text type="secondary">组件声明无变化。</Typography.Text> : <div className="ms-resource-references">
        {diff.items.map(row => <article key={row.id} className="ms-resource-reference">
          <Space wrap><Tag color={row.kind === "added" ? "success" : row.kind === "removed" ? "error" : "warning"}>{ { added: "新增", removed: "移除", changed: "变更" }[row.kind]}</Tag>
            <strong>{row.after?.name ?? row.before?.name}</strong><Typography.Text code>{row.id}</Typography.Text></Space>
          {row.changes.map(change => <div key={change}>{labels[change]}{change === "version" && `：${row.before?.packageVersion ?? "未知"} → ${row.after?.packageVersion ?? "未知"}`}</div>)}
        </article>)}
      </div>}
  </section>;
}
