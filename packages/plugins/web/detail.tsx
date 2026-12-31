import { translate, useT } from "@mothership/ui/i18n";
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
  get running() { return translate("common.running"); }, get disabled() { return translate("common.disabled"); }, get missing() { return translate("plugins.notInstalled"); }, get failed() { return translate("common.failed"); },
  get unknown() { return translate("plugins.statusUnknown"); }, get "restart-required"() { return translate("plugins.restartRequired"); },
};

/** Reflects the resource switch and current version withdrawal as separate signals. */
export function PluginPublicationStatus({ entry }: { entry: PluginEntry }) {
  const t = useT();
  return <Space wrap size={4}>
    {currentPluginVersion(entry)?.withdrawnAt && <Tag color="error">{t("plugins.currentVersionUnlisted")}</Tag>}
    <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? t("common.enabled") : t("common.disabled")}</Tag>
  </Space>;
}

/** Keeps one immutable version's inventory and file navigation inside the resource detail. */
function VersionFiles({ api, entry, version, initialPath }: { api: BrowserApi; entry: PluginEntry; version: PluginVersion; initialPath?: string }) {
  const t = useT();
  const [tab, setTab] = useState(initialPath ? "files" : "components");
  const [path, setPath] = useState<string | undefined>(initialPath);
  const sources = useQuery({
    queryKey: ["/api/plugins", entry.id, version.id, "source-code"],
    enabled: tab === "source-code",
    queryFn: ({ signal }) => pluginAdminApi(api).sourceCode(entry.id, version.id, signal),
  });
  return <div className="plugin-version-content">
    <Typography.Text strong>v{version.definition.packageVersion} {t("plugins.frozenContent")}</Typography.Text>
    <Tabs aria-label={t("plugins.versionContent", { packageVersion: version.definition.packageVersion })} activeKey={tab} onChange={setTab} items={[
      { key: "components", label: t("plugins.components"), children: <PluginComponentsView definition={version.definition} onFile={file => { setPath(file); setTab("files"); }}/> },
      { key: "files", label: t("plugins.packageFiles"), children: <PluginFiles api={api} files={version.definition.files} target={{ resourceId: entry.id, versionId: version.id }} packageVersion={version.definition.packageVersion} path={path} onSelect={setPath}/> },
      { key: "source-code", label: t("plugins.sourceProvenance"), children: sources.isError
        ? <Alert type="error" title={t("plugins.couldNotLoadSourceInformation")} action={<Button onClick={() => void sources.refetch()}>{t("common.retry")}</Button>}/>
        : sources.isPending ? <Typography.Text>{t("plugins.loadingSourceInformation")}</Typography.Text> : <PluginSourceCodeView sources={sources.data}/> },
    ]}/>
  </div>;
}

/** Read-only release detail. Resource and version actions can be supplied by the parent management page. */
export function PluginDetailDrawer({ api, entry, author, open, onClose, actions, versionActions, readNotice }: {
  api: BrowserApi; entry: PluginEntry; author?: string; open: boolean; onClose: () => void;
  actions?: ReactNode; versionActions?: (version: PluginVersion) => ReactNode; readNotice?: ReactNode;
}) {
  const t = useT();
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
        { key: "version", label: t("common.currentRelease"), children: current ? `v${current.definition.packageVersion}` : "—" },
        current?.definition.adminUpload ? { key: "author", label: t("plugins.versionSource"), children: t("plugins.administratorUpload") }
          : { key: "author", label: t("plugins.submittedBy"), children: author ?? t("common.unknown") },
        { key: "scope", label: t("common.access"), children: <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
      ]}/>
      {current && <PluginComponentsView title={t("plugins.componentsInCurrentRelease")} definition={current.definition} onFile={path => {
        setFilesVersion(current.id);
        // Repeat navigation must reopen the file tab even when its path has not changed.
        setComponentFile(previous => ({ path, request: (previous?.request ?? 0) + 1 }));
      } }/>}
      <section aria-label={t("plugins.latestWorkspaceReport")}>
        <Typography.Title level={5}>{t("plugins.latestWorkspaceReport")}</Typography.Title>
        {receipts.isError ? <Alert type="error" title={t("plugins.couldNotLoadReport")} action={<Button onClick={() => void receipts.refetch()}>{t("common.retry")}</Button>}/> :
          receipts.isPending ? <Typography.Text>{t("plugins.loadingReport")}</Typography.Text> :
          !receipts.data.length ? <div className="ms-resource-reference"><Typography.Text type="secondary">{t("plugins.noWorkspaceReportYetInstallationStatus")}</Typography.Text></div> :
          <div className="ms-resource-references">{receipts.data.map(row => <article key={row.id} className="ms-resource-reference">
            <strong>{t("common.workspace2")} {row.workspaceId}</strong>
            <p>{t("plugins.workspaceReport")} {entry.versions.find(v => v.id === row.versionId)?.definition.packageVersion ?? row.versionId ?? t("plugins.versionUnknown")} ·
              {receiptStatus[row.observed]}</p>
            {row.observedAt && <TableDateTime value={row.observedAt}/>}
          </article>)}</div>}
      </section>
      <section aria-label={t("common.versionHistory2")}>
        <Typography.Title level={5}>{t("common.versionHistory2")}</Typography.Title>
        {entry.versions.length ? <div className="ms-resource-references">{entry.versions.map(version => <article className="ms-resource-reference plugin-version-card" key={version.id}>
          <div className="ms-toolbar plugin-version-header">
            <Space wrap size={8}>
              <Typography.Text strong>v{version.definition.packageVersion}</Typography.Text>
              {version.id === entry.currentVersionId && <Tag>{t("common.currentRelease")}</Tag>}
              {version.withdrawnAt ? <Tag color="error">{t("plugins.unlisted")}</Tag> : <Tag color="success">{version.definition.adminUpload ? t("plugins.administratorUpload") : t("plugins.reviewed")}</Tag>}
            </Space>
            <Space wrap size={8}><Button type="link" aria-expanded={filesVersion === version.id}
              onClick={() => (setComponentFile(undefined), setFilesVersion(previous => previous === version.id ? undefined : version.id))}>
              {filesVersion === version.id ? t("plugins.hideContent") : t("common.viewContent")}
            </Button>{versionActions?.(version)}</Space>
          </div>
          <TableDateTime value={version.publishedAt}/>
          {version.notes && <p className="plugin-multiline">{version.notes}</p>}
          {filesVersion === version.id && <div ref={content}><VersionFiles key={version.id + ":" + (componentFile?.request ?? 0)} api={api} entry={entry} version={version} initialPath={componentFile?.path}/></div>}
        </article>)}</div> : <Empty description={t("plugins.noReleasesYet")}/>}
      </section>
      <Typography.Text type="secondary">{t(entry.forceInstall ? "plugins.forceInstallHelp" : "plugins.workspaceUsersChooseWhenToUpdate")}</Typography.Text>
    </Space>
  </SystemResourceDrawer>;
}
