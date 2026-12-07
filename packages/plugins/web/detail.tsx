import { PluginComponentsView } from "./components";
import { useQuery } from "@tanstack/react-query";
import type { PluginReceiptReply } from "../contracts";
import { Alert, Button, Descriptions, Empty, Space, Tag, Typography } from "antd";
import { useState, useRef, useLayoutEffect, type ReactNode } from "react";
import { OrganizationScope, SystemResourceDrawer } from "@mothership/publications/web";
import { TableDateTime, type BrowserApi } from "@mothership/ui";
import { PluginFiles } from "./files";
import { currentPluginVersion, type PluginEntry, type PluginVersion } from "./resource";

const receiptStatus = {
  running: "运行中", disabled: "已停用", missing: "未安装", failed: "失败",
  unknown: "状态未知", "restart-required": "需要重启",
};

/** Reflects the resource switch and current version withdrawal as separate signals. */
export function PluginPublicationStatus({ entry }: { entry: PluginEntry }) {
  return <Space wrap size={4}>
    {currentPluginVersion(entry)?.withdrawnAt && <Tag color="error">当前版本已下架</Tag>}
    <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? "已启用" : "已停用"}</Tag>
  </Space>;
}

function VersionFiles({ api, entry, version, initialPath }: { api: BrowserApi; entry: PluginEntry; version: PluginVersion; initialPath?: string }) {
  const [path, setPath] = useState<string | undefined>(initialPath);
  return <Space orientation="vertical" size={16} className="ms-full-width"><PluginComponentsView definition={version.definition} onFile={setPath}/>
    <PluginFiles api={api} files={version.definition.files} target={{ resourceId: entry.id, versionId: version.id }} path={path} onSelect={setPath}/></Space>;
}

/** Read-only release detail. Resource and version actions can be supplied by the parent management page. */
export function PluginDetailDrawer({ api, entry, author, open, onClose, actions, versionActions, readNotice }: {
  api: BrowserApi; entry: PluginEntry; author?: string; open: boolean; onClose: () => void;
  actions?: ReactNode; versionActions?: (version: PluginVersion) => ReactNode; readNotice?: ReactNode;
}) {
  const [filesVersion, setFilesVersion] = useState<string>();
  const [componentPath, setComponentPath] = useState<string>();
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (componentPath) content.current?.scrollIntoView({ block: "start" }); }, [filesVersion, componentPath]);
  const current = currentPluginVersion(entry);
  const receipts = useQuery({
    queryKey: ["/api/plugins", entry.id, "receipts"],
    enabled: open,
    queryFn: ({ signal }) => api<PluginReceiptReply[]>("/api/plugins/" + entry.id + "/receipts", "GET", undefined, signal),
    refetchInterval: open ? 60000 : false,
  });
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
      {current && <PluginComponentsView definition={current.definition} onFile={file => { setFilesVersion(current.id); setComponentPath(file); } }/>}
      <section aria-label="工作台最近回执">
        <Typography.Title level={5}>工作台最近回执</Typography.Title>
        {receipts.isError ? <Alert type="error" title="回执读取失败" action={<Button onClick={() => void receipts.refetch()}>重试</Button>}/> :
          receipts.isPending ? <Typography.Text>正在读取回执…</Typography.Text> :
          !receipts.data.length ? <Typography.Text type="secondary">暂无工作台回报，安装状态未知。</Typography.Text> :
          <div className="ms-resource-references">{receipts.data.map(row => <article key={row.id} className="ms-resource-reference">
            <strong>工作台 {row.workspaceId}</strong>
            <p>工作台上报 · {entry.versions.find(v => v.id === row.versionId)?.definition.packageVersion ?? row.versionId ?? "版本未知"} ·
              {receiptStatus[row.observed]}</p>
            {row.observedAt && <TableDateTime value={row.observedAt}/>}
          </article>)}</div>}
      </section>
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
              onClick={() => (setComponentPath(undefined), setFilesVersion(previous => previous === version.id ? undefined : version.id))}>
              {filesVersion === version.id ? "收起内容" : "查看内容"}
            </Button>{versionActions?.(version)}</Space>
          </div>
          <TableDateTime value={version.publishedAt}/>
          {version.notes && <p className="plugin-multiline">{version.notes}</p>}
          {filesVersion === version.id && <div ref={content}><VersionFiles key={version.id + ":" + (componentPath ?? "")} api={api} entry={entry} version={version} initialPath={componentPath}/></div>}
        </article>)}</div> : <Empty description="暂无发布版本"/>}
      </section>
      <Typography.Text type="secondary">版本更新由工作台用户主动选择。旧版仍获授权且可用时可以继续使用。</Typography.Text>
    </Space>
  </SystemResourceDrawer>;
}
