import { PluginComponentsView } from "./components";
import { useQuery } from "@tanstack/react-query";
import type { PluginReceiptReply } from "../contracts";
import { Alert, Button, Descriptions, Empty, Space, Tabs, Tag, Typography } from "antd";
import { useState, useRef, useLayoutEffect, type ReactNode } from "react";
import { OrganizationScope, SystemResourceDrawer } from "@mothership/publications/web";
import { TableDateTime, type BrowserApi } from "@mothership/ui";
import { pluginDisplayFields } from "./localization";
import { PluginFiles } from "./files";
import { currentPluginVersion, pluginAdminApi, type PluginEntry, type PluginVersion } from "./resource";
import { PluginSourceCodeView } from "./source-code";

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

/** Keeps one immutable version's inventory and file navigation inside the resource detail. */
function VersionFiles({ api, entry, version, initialPath }: { api: BrowserApi; entry: PluginEntry; version: PluginVersion; initialPath?: string }) {
  const [tab, setTab] = useState(initialPath ? "files" : "components");
  const [path, setPath] = useState<string | undefined>(initialPath);
  const sources = useQuery({
    queryKey: ["/api/plugins", entry.id, version.id, "source-code"],
    enabled: tab === "source-code",
    queryFn: ({ signal }) => pluginAdminApi(api).sourceCode(entry.id, version.id, signal),
  });
  return <div className="plugin-version-content">
    <Typography.Text strong>v{version.definition.packageVersion} · 冻结内容</Typography.Text>
    <Tabs aria-label={`v${version.definition.packageVersion} 版本内容`} activeKey={tab} onChange={setTab} items={[
      { key: "components", label: "包含组件", children: <PluginComponentsView definition={version.definition} onFile={file => { setPath(file); setTab("files"); }}/> },
      { key: "files", label: "包内文件", children: <PluginFiles api={api} files={version.definition.files} target={{ resourceId: entry.id, versionId: version.id }} packageVersion={version.definition.packageVersion} path={path} onSelect={setPath}/> },
      { key: "source-code", label: "源码来源", children: sources.isError
        ? <Alert type="error" title="源码来源读取失败" action={<Button onClick={() => void sources.refetch()}>重试</Button>}/>
        : sources.isPending ? <Typography.Text>正在读取源码来源…</Typography.Text> : <PluginSourceCodeView sources={sources.data}/> },
    ]}/>
  </div>;
}

/** Read-only release detail. Resource and version actions can be supplied by the parent management page. */
export function PluginDetailDrawer({ api, entry, author, open, onClose, actions, versionActions, readNotice }: {
  api: BrowserApi; entry: PluginEntry; author?: string; open: boolean; onClose: () => void;
  actions?: ReactNode; versionActions?: (version: PluginVersion) => ReactNode; readNotice?: ReactNode;
}) {
  const [filesVersion, setFilesVersion] = useState<string>();
  const [componentFile, setComponentFile] = useState<{ path: string; request: number }>();
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (componentFile) content.current?.scrollIntoView({ block: "start" }); }, [filesVersion, componentFile]);
  const current = currentPluginVersion(entry);
  const description = current && pluginDisplayFields(current.definition).description;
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
      {description && <Typography.Paragraph>{description}</Typography.Paragraph>}
      <Descriptions column={1} size="small" items={[
        { key: "version", label: "当前发布", children: current ? `v${current.definition.packageVersion}` : "—" },
        current?.definition.adminUpload ? { key: "author", label: "版本来源", children: "管理员上传" }
          : { key: "author", label: "投稿作者", children: author ?? "未知" },
        { key: "scope", label: "使用授权", children: <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
      ]}/>
      {current && <PluginComponentsView title="当前发布包含的组件" definition={current.definition} onFile={path => {
        setFilesVersion(current.id);
        // Repeat navigation must reopen the file tab even when its path has not changed.
        setComponentFile(previous => ({ path, request: (previous?.request ?? 0) + 1 }));
      } }/>}
      <section aria-label="工作台最近回执">
        <Typography.Title level={5}>工作台最近回执</Typography.Title>
        {receipts.isError ? <Alert type="error" title="回执读取失败" action={<Button onClick={() => void receipts.refetch()}>重试</Button>}/> :
          receipts.isPending ? <Typography.Text>正在读取回执…</Typography.Text> :
          !receipts.data.length ? <div className="ms-resource-reference"><Typography.Text type="secondary">暂无工作台回报，安装状态未知。</Typography.Text></div> :
          <div className="ms-resource-references">{receipts.data.map(row => <article key={row.id} className="ms-resource-reference">
            <strong>工作台 {row.workspaceId}</strong>
            <p>工作台上报 · {entry.versions.find(v => v.id === row.versionId)?.definition.packageVersion ?? row.versionId ?? "版本未知"} ·
              {receiptStatus[row.observed]}</p>
            {row.observedAt && <TableDateTime value={row.observedAt}/>}
          </article>)}</div>}
      </section>
      <section aria-label="版本记录">
        <Typography.Title level={5}>版本记录</Typography.Title>
        {entry.versions.length ? <div className="ms-resource-references">{entry.versions.map(version => <article className="ms-resource-reference plugin-version-card" key={version.id}>
          <div className="ms-toolbar plugin-version-header">
            <Space wrap size={8}>
              <Typography.Text strong>v{version.definition.packageVersion}</Typography.Text>
              {version.id === entry.currentVersionId && <Tag>当前发布</Tag>}
              {version.withdrawnAt ? <Tag color="error">已下架</Tag> : <Tag color="success">{version.definition.adminUpload ? "管理员上传" : "已审核"}</Tag>}
            </Space>
            <Space wrap size={8}><Button type="link" aria-expanded={filesVersion === version.id}
              onClick={() => (setComponentFile(undefined), setFilesVersion(previous => previous === version.id ? undefined : version.id))}>
              {filesVersion === version.id ? "收起内容" : "查看内容"}
            </Button>{versionActions?.(version)}</Space>
          </div>
          <TableDateTime value={version.publishedAt}/>
          {version.notes && <p className="plugin-multiline">{version.notes}</p>}
          {filesVersion === version.id && <div ref={content}><VersionFiles key={version.id + ":" + (componentFile?.request ?? 0)} api={api} entry={entry} version={version} initialPath={componentFile?.path}/></div>}
        </article>)}</div> : <Empty description="暂无发布版本"/>}
      </section>
      <Typography.Text type="secondary">版本更新由工作台用户主动选择。旧版仍获授权且可用时可以继续使用。</Typography.Text>
    </Space>
  </SystemResourceDrawer>;
}
