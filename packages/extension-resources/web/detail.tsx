import { Alert, Button, Descriptions, Empty, Space, Spin, Table, Tabs, Tag, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { TableDateTime, usePermissions, type BrowserApi } from "@mothership/ui";
import { OrganizationScope, ResourceHistory, SystemResourceDrawer } from "@mothership/publications/web";
import { referenceLabel, type ResourceReference } from "@mothership/publications/contracts";
import type { ReactNode } from "react";
import { contentRows, current, path, type Entry, type Release } from "./resource";

function Status({ entry, version }: { entry: Entry; version: Release }) {
  return <Space wrap size={4}>
    {version.withdrawnAt ? <Tag color="error">已撤回</Tag> : entry.currentVersionId === version.id
      ? <Tag color="success">当前发布</Tag> : <Tag>历史版本</Tag>}
    {!entry.enabled && <Tag>已停用</Tag>}
    {!version.definition.available && <Tag color="error">协议不兼容</Tag>}
  </Space>;
}

function Content({ entry }: { entry: Entry }) {
  const version = current(entry);
  const rows = contentRows(entry);
  const changes = rows.filter(row => row.published !== row.draft).length;
  return <Space orientation="vertical" size={16} className="ms-full-width">
    {entry.draft && <Alert showIcon type="info" title={!version ? "草稿尚未发布" :
      changes ? "草稿有 " + changes + " 处修改，发布后才会更新当前版本。" : "草稿与当前发布版内容相同。"}/>}
    {rows.map(row => <div key={row.key} className="ms-version">
      <Space wrap><Typography.Text strong>{row.label}</Typography.Text>
        {version && entry.draft && row.published !== row.draft && <Tag color="warning">已修改</Tag>}
      </Space>
      {version && <><div className="ms-cell-note">当前版本 v{version.number}</div><pre>{row.published ?? "无此字段"}</pre></>}
      {entry.draft && (!version || row.published !== row.draft) &&
        <><div className="ms-cell-note">草稿</div><pre>{row.draft ?? "已移除"}</pre></>}
    </div>)}
  </Space>;
}

function References({ entry, api }: { entry: Entry; api: BrowserApi }) {
  const allowed = !!usePermissions()["agent.read"];
  const references = useQuery({ queryKey: [path, entry.id, "references", entry.revision], enabled: allowed, staleTime: 0,
    queryFn: ({ signal }) => api<ResourceReference[]>(path + "/" + entry.id + "/references", "GET", undefined, signal) });
  if (!allowed) return <Alert type="info" showIcon title="需要 Agent 读取权限才能查看引用"/>;
  if (references.isPending) return <Spin/>;
  if (references.error) return <Alert type="error" showIcon title={references.error.message}
    action={<Button onClick={() => void references.refetch()}>重试</Button>}/>;
  return <Space orientation="vertical" className="ms-full-width" size={16}>
    <Typography.Text type="secondary">Agent 固定使用所选版本。发布新版不会改变已有引用，停用、撤回或失去授权后调用将被拒绝。</Typography.Text>
    {references.data.length ? references.data.map(row => {
      const ref = referenceLabel(row);
      return <div className="ms-version" key={ref.key}>
        <Typography.Title level={5}>{ref.label}</Typography.Title>
        <OrganizationScope api={api} organizationIds={row.organizationIds} userIds={row.userIds}/>
        {entry.versions.filter(version => row.dependencyVersionIds?.includes(version.id)).map(version =>
          <div key={version.id}><Space wrap><span>固定 v{version.number}</span><Status entry={entry} version={version}/></Space></div>)}
      </div>;
    }) : <Empty description="暂无固定引用" image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
  </Space>;
}

/** Preserve the selected tab while editing the draft or grants in a separate drawer. */
export function ResourceDetails({ entry, api, open, actions, onClose, onVersion }: {
  entry: Entry; api: BrowserApi; open: boolean; actions: ReactNode; onClose(): void; onVersion(version: Release): void;
}) {
  const publish = usePermissions()["extensionResource.publish"];
  return <SystemResourceDrawer title={entry.name} subtitle={entry.key} open={open} onClose={onClose} actions={actions}>
    <Tabs items={[
      { key: "content", label: "模板内容", children: <Content entry={entry}/> },
      { key: "versions", label: "发布版本", children: <Table<Release> rowKey="id" size="small" scroll={{ x: 690 }}
        locale={{ emptyText: "尚未发布" }} dataSource={entry.versions} pagination={{ hideOnSinglePage: true }}
        expandable={{ expandedRowRender: ({ definition }) => <Descriptions size="small" column={1} items={[
          { key: "tool", label: "只读工具", children: definition.tool + " · 协议 " + definition.protocol },
          { key: "description", label: "用途", children: definition.description },
          ...Object.entries(definition.fields).map(([key, label]) => ({ key: "field." + key, label,
            children: <div className="ms-version"><pre>{definition.values[key]}</pre></div> })),
        ]}/> }} columns={[
          { title: "版本", width: 70, render: (_, row) => "v" + row.number },
          { title: "名称", dataIndex: "name" },
          { title: "状态", render: (_, row) => <Status entry={entry} version={row}/> },
          { title: "发布时间", width: 130, render: (_, row) => <TableDateTime value={row.publishedAt}/> },
          { title: "操作", fixed: "right", width: 92, render: (_, row) => publish &&
            <Button type="link" danger={!row.withdrawnAt} disabled={!!row.withdrawnAt && !row.definition.available}
              onClick={() => onVersion(row)}>{row.withdrawnAt ? "恢复" : "撤回"}</Button> },
        ]}/> },
      { key: "references", label: "引用关系", children: <References entry={entry} api={api}/> },
      { key: "history", label: "操作记录", children: <ResourceHistory api={api} path={path} resourceId={entry.id}/> },
    ]}/>
  </SystemResourceDrawer>;
}
