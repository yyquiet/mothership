import { Button, Descriptions, Empty, Space, Tag, Typography } from "antd";
import { useState, type ReactNode } from "react";
import { OrganizationScope, SystemResourceDrawer } from "@mothership/publications/web";
import { TableDateTime, type BrowserApi } from "@mothership/ui";
import { PluginFiles } from "./files";
import { currentPluginVersion, type PluginEntry, type PluginVersion } from "./resource";

/** Reflects the resource switch and current version withdrawal as separate signals. */
export function PluginPublicationStatus({ entry }: { entry: PluginEntry }) {
  return <Space wrap size={4}>
    {currentPluginVersion(entry)?.withdrawnAt && <Tag color="error">当前版本已下架</Tag>}
    <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? "已启用" : "已停用"}</Tag>
  </Space>;
}

function VersionFiles({ api, entry, version }: { api: BrowserApi; entry: PluginEntry; version: PluginVersion }) {
  const [path, setPath] = useState<string>();
  return <PluginFiles api={api} files={version.definition.files} target={{ resourceId: entry.id, versionId: version.id }} path={path} onSelect={setPath}/>;
}

/** Read-only release detail. Resource and version actions can be supplied by the parent management page. */
export function PluginDetailDrawer({ api, entry, author, open, onClose, actions, versionActions, readNotice }: {
  api: BrowserApi; entry: PluginEntry; author?: string; open: boolean; onClose: () => void;
  actions?: ReactNode; versionActions?: (version: PluginVersion) => ReactNode; readNotice?: ReactNode;
}) {
  const [filesVersion, setFilesVersion] = useState<string>();
  const current = currentPluginVersion(entry);
  return <SystemResourceDrawer open={open} title={entry.name} subtitle={current?.definition.packageName}
    status={<PluginPublicationStatus entry={entry}/>} actions={actions} onClose={onClose}>
    <Space orientation="vertical" size={20} className="ms-full-width plugin-break">
      {readNotice}
      {current?.definition.description && <Typography.Paragraph>{current.definition.description}</Typography.Paragraph>}
      <Descriptions column={1} size="small" items={[
        { key: "version", label: "当前发布", children: current ? `v${current.definition.packageVersion}` : "—" },
        { key: "author", label: "投稿作者", children: author ?? "未知" },
        { key: "scope", label: "组织授权", children: <OrganizationScope api={api} organizationIds={entry.organizationIds}/> },
      ]}/>
      <section aria-label="版本记录">
        <Typography.Title level={5}>版本记录</Typography.Title>
        {entry.versions.length ? <div className="ms-resource-references">{entry.versions.map(version => <article className="ms-resource-reference" key={version.id}>
          <div className="ms-toolbar plugin-version-header">
            <Space wrap size={8}>
              <Typography.Text strong>v{version.definition.packageVersion}</Typography.Text>
              {version.id === entry.currentVersionId && <Tag>当前发布</Tag>}
              {version.withdrawnAt ? <Tag color="error">已下架</Tag> : <Tag color="success">已审核</Tag>}
            </Space>
            <Space wrap size={8}><Button type="link" aria-expanded={filesVersion === version.id}
              onClick={() => setFilesVersion(previous => previous === version.id ? undefined : version.id)}>
              {filesVersion === version.id ? "收起文件" : "查看文件"}
            </Button>{versionActions?.(version)}</Space>
          </div>
          <TableDateTime value={version.publishedAt}/>
          {version.notes && <p className="plugin-multiline">{version.notes}</p>}
          {filesVersion === version.id && <VersionFiles key={version.id} api={api} entry={entry} version={version}/>}
        </article>)}</div> : <Empty description="暂无发布版本"/>}
      </section>
      <Typography.Text type="secondary">版本更新由工作台用户主动选择。旧版仍获授权且可用时可以继续使用。</Typography.Text>
    </Space>
  </SystemResourceDrawer>;
}
