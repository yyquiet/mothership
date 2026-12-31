import { useT } from "@mothership/ui/i18n";
import { pluginComponentCount } from "./localization";
import { Alert, Button, Empty, Select, Space, Spin, Switch, Table, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { OrganizationGrantDrawer, OrganizationScope, ResourceHistory } from "@mothership/publications/web";
import { FailureText, ArrowUpOutlined, usePermissions, PageHeader, TableDateTime, WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { PluginSubmission } from "../contracts";
import { PluginAvailabilityDialog } from "./actions";
import { PluginDetailDrawer, PluginPublicationStatus } from "./detail";
import { PluginReviewDrawer } from "./review";
import { PluginUploadDrawer } from "./upload";
import { canUploadPlugins, currentPluginVersion, pluginAdminApi, pluginPath, submissionsPath, type PluginAvailabilityAction, type PluginEntry } from "./resource";
import "./plugins.css";

type Overlay = { type: "review" | "detail"; id: string } | { type: "history" | "upload" };
type DirectoryRow = { id: string; name: string };

function PublicationHistoryDrawer({ api, entries, onClose }: { api: BrowserApi; entries: PluginEntry[]; onClose: () => void }) {
  const t = useT();
  const [selected, setSelected] = useState<string>();
  const id = selected ?? entries[0]?.id;
  return <WorkDrawer open title={t("common.activityLog")} size={680} onClose={onClose} footer={null}>
    {id ? <Space orientation="vertical" size={16} className="ms-full-width">
      <Select className="ms-full-width" aria-label={t("plugins.selectAPluginToViewReleases")} value={id} onChange={setSelected}
        options={entries.map(entry => ({ value: entry.id, label: entry.name }))}/>
      <ResourceHistory api={api} path={pluginPath} resourceId={id}/>
    </Space> : <Empty description={t("plugins.noPluginReleases")}/>}
  </WorkDrawer>;
}

/** Platform plugin publication management. The caller supplies the current account and query scope. */
export function PluginsPage({ api }: { api: BrowserApi }) {
  const t = useT();
  const permissions = usePermissions();
  const canUpload = canUploadPlugins(permissions);
  const plugins = pluginAdminApi(api);
  const client = useQueryClient();
  const [tab, setTab] = useState("published");
  const [overlay, setOverlay] = useState<Overlay>();
  const [grant, setGrant] = useState<PluginEntry>();
  const savedGrant = useRef(false);
  const [confirmation, setConfirmation] = useState<{ entry: PluginEntry; action: PluginAvailabilityAction }>();
  const entries = useQuery({ queryKey: [pluginPath], queryFn: ({ signal }) => plugins.entries(signal) });
  const submissions = useQuery({ queryKey: [submissionsPath], enabled: !!permissions["plugin.review"], queryFn: ({ signal }) => plugins.submissions(signal) });
  const users = useQuery({ queryKey: ["users"], enabled: !!permissions["user.read"] && !!submissions.data?.length,
    queryFn: ({ signal }) => api<DirectoryRow[]>("/api/users", "GET", undefined, signal) });
  const organizations = useQuery({ queryKey: ["organizations"],
    queryFn: ({ signal }) => api<DirectoryRow[]>("/api/organizations", "GET", undefined, signal) });
  const detail = useQuery({ queryKey: [pluginPath, overlay?.type === "detail" ? overlay.id : null], enabled: overlay?.type === "detail",
    queryFn: ({ signal }) => plugins.entry(overlay?.type === "detail" ? overlay.id : "", signal) });
  const shown = detail.data;
  const canChangeList = entries.isSuccess && entries.fetchStatus === "idle";
  const canChangeDetail = detail.isSuccess && detail.fetchStatus === "idle";
  const pending = submissions.data?.filter(row => row.status === "pending") ?? [];
  const authorsByVersion = new Map(submissions.data?.filter(row => row.publishedVersionId)
    .map(row => [row.publishedVersionId, row.authorId]));
  const namesByUser = new Map(users.data?.map(({ id, name }) => [id, name]));
  const namesByOrganization = new Map(organizations.data?.map(({ id, name }) => [id, name]));
  const authorName = (id: string) => namesByUser.get(id) || (users.isFetching ? t("plugins.loadingAuthor") : t("plugins.unknownAuthor"));
  const organizationName = (id: string) => namesByOrganization.get(id) || (organizations.isPending ? t("plugins.loadingSourceOrganization") : t("plugins.unknownOrganization"));
  function releaseAuthor(entry: PluginEntry) {
    const id = authorsByVersion.get(entry.currentVersionId);
    return id ? authorName(id) : t("common.unknown");
  }
  const close = () => setOverlay(undefined);
  const openUpload = () => setOverlay({ type: "upload" });
  const openDetail = (id: string) => setOverlay({ type: "detail", id });
  const openReview = (id: string) => setOverlay({ type: "review", id });
  const refresh = () => client.invalidateQueries({ queryKey: [pluginPath] });
  // 以服务器回读的修订为准，冲突和回执丢失都刷新，不自动重放写入。
  const forceInstall = useMutation({
    mutationFn: (entry: PluginEntry) => plugins.setForceInstall(entry, !entry.forceInstall),
    onSettled: refresh,
  });
  async function refreshSavedGrant() {
    await refresh();
    savedGrant.current = true;
  }
  function closeGrant() {
    // A dismissed editor can have failed with a revision conflict. Both sources may be stale.
    if (!savedGrant.current) void refresh();
    savedGrant.current = false;
    setGrant(undefined);
  }
  async function refreshLists() {
    await Promise.all([
      refresh(),
      client.invalidateQueries({ queryKey: [submissionsPath], exact: true }),
    ]);
  }

  return <section className="ms-page">
    <PageHeader title={t("common.pluginCenter")} description={t("common.platformAllOrganizations")} extra={<Space wrap>
      <Button disabled={entries.isPending || entries.isError} onClick={() => setOverlay({ type: "history" })}>{t("common.activityLog")}</Button>
      {canUpload && <Button type="primary" icon={<ArrowUpOutlined/>} onClick={openUpload}>{t("plugins.uploadPlugin")}</Button>}
    </Space>}/>
    {(users.error || organizations.error) && <Alert type="warning" showIcon title={t("plugins.couldNotLoadAuthorOrOrganization")}
      action={<Button onClick={() => { if (users.error) void users.refetch(); if (organizations.error) void organizations.refetch(); }}>{t("common.retry")}</Button>}/>}
    {submissions.error && <Alert type="error" showIcon title={t("plugins.couldNotLoadSubmissions")} description={<FailureText failure={submissions.error}/>}
      action={<Button loading={submissions.isFetching} onClick={() => void submissions.refetch()}>{t("common.retry")}</Button>}/>}
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "published", label: t("plugins.publishedPlugins"), children: <div className="plugin-list-panel">
        <Typography.Text type="secondary">{t("plugins.eachRowManagesAnEntireBundle")}</Typography.Text>
        <p className="plugin-scroll-hint ms-cell-note">{t("plugins.scrollHorizontallyActionsStayOnThe")}</p>
        {entries.error && <Alert type="error" showIcon title={t("plugins.couldNotLoadPublishedPlugins")} description={<FailureText failure={entries.error}/>}
          action={<Button loading={entries.isFetching} onClick={() => void entries.refetch()}>{t("common.retry")}</Button>}/>}
        {forceInstall.error && <Alert type="error" showIcon closable onClose={() => forceInstall.reset()}
          title={t("plugins.forceInstallFailed", { name: forceInstall.variables.name })} description={<FailureText failure={forceInstall.error}/>}/>}
        <Table<PluginEntry> className="plugin-directory-table" rowKey="id" dataSource={entries.data} loading={entries.isFetching} tableLayout="fixed" scroll={{ x: 1100 }} pagination={{ hideOnSinglePage: true }}
          locale={{ emptyText: entries.isError ? t("common.couldNotLoadList") : <Empty description={t("plugins.noPublishedPluginsYet")}><Space wrap>
            {canUpload && <Button type="link" onClick={openUpload}>{t("plugins.uploadPackage")}</Button>}
            {permissions["plugin.review"] && <Button onClick={() => setTab("pending")}>{t("plugins.viewQueue")}</Button>}
          </Space></Empty> }}
          columns={[
            { title: t("plugins.plugin"), width: 232, render: (_, entry) => <div className="plugin-table-identity">
              <Button type="link" className="plugin-name-link" onClick={() => openDetail(entry.id)}>{entry.name}</Button>
              <small className="ms-cell-note plugin-break">{currentPluginVersion(entry)?.definition.packageName}</small>
            </div> },
            { title: t("common.currentRelease"), width: 132, render: (_, entry) => {
              const version = currentPluginVersion(entry);
              return version ? <><strong>v{version.definition.packageVersion}</strong>
                <small className="ms-cell-note">{version.definition.adminUpload ? t("plugins.administratorUpload") : t("plugins.author") + releaseAuthor(entry)}</small></> : "—";
            } },
            { title: t("plugins.components"), width: 100, render: (_, entry) => <Button type="link" onClick={() => openDetail(entry.id)}>{pluginComponentCount(currentPluginVersion(entry)?.definition.components)}</Button> },
            { title: t("plugins.listingStatus"), width: 124, render: (_, entry) => <PluginPublicationStatus entry={entry}/> },
            { title: t("plugins.forceInstall"), width: 112, render: (_, entry) => <Switch checked={entry.forceInstall === true}
              aria-label={t("plugins.forceInstallLabel", { name: entry.name })} title={t("plugins.forceInstallHelp")}
              disabled={!permissions["plugin.forceInstall"] || !canChangeList || forceInstall.isPending}
              loading={forceInstall.isPending && forceInstall.variables.id === entry.id} onChange={() => forceInstall.mutate(entry)}/> },
            { title: t("common.access"), width: 136, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
            { title: t("common.published"), width: 120, render: (_, entry) => <TableDateTime value={currentPluginVersion(entry)?.publishedAt}/> },
            { title: t("common.actions"), width: 144, fixed: "right", render: (_, entry) => <Space size={8} wrap>
              <Button type="link" onClick={() => openDetail(entry.id)}>{t("common.view")}</Button>
              {permissions["plugin.grant"] && <Button type="link" disabled={!canChangeList} onClick={() => setGrant(entry)}>{t("common.access2")}</Button>}
              {permissions["plugin.enable"] && <Button type="link" danger={entry.enabled} disabled={!canChangeList}
                onClick={() => setConfirmation({ entry, action: { type: entry.enabled ? "disable" : "enable" } })}>
                {entry.enabled ? t("common.disable") : t("plugins.list")}
              </Button>}
            </Space> },
          ]}/>
        {Boolean(entries.data?.length) && <Typography.Text type="secondary">{t("plugins.afterConfirmedAccessLossManagedPlugins")}</Typography.Text>}
      </div> },
      ...(permissions["plugin.review"] ? [{ key: "pending", label: <Space size={6}>{t("plugins.pendingReview")}{pending.length > 0 && <Tag color="warning">{pending.length}</Tag>}</Space>,
        children: <div className="plugin-list-panel">
          <Typography.Text type="secondary">{t("plugins.reviewMemberSubmissionsByVersionDirect")}</Typography.Text>
          <p className="plugin-scroll-hint ms-cell-note">{t("plugins.scrollHorizontallyActionsStayOnThe")}</p>
          <Table<PluginSubmission> className="plugin-directory-table" rowKey="id" dataSource={pending} loading={submissions.isFetching} tableLayout="fixed" scroll={{ x: 1100 }}
            pagination={{ hideOnSinglePage: true }} locale={{ emptyText: submissions.error ? t("common.couldNotLoadList") : <Empty description={t("plugins.noPendingSubmissions")}/> }}
            columns={[
              { title: t("plugins.submittedPlugin"), width: 280, render: (_, row) => <div className="plugin-table-identity"><strong>{row.name}</strong><small className="ms-cell-note plugin-break">{row.packageName}</small></div> },
              { title: t("common.version"), width: 112, render: (_, row) => <><strong>v{row.packageVersion}</strong>
                <small className="ms-cell-note">{row.resourceId ? t("plugins.updateExistingPlugin") : t("plugins.firstListing")}</small></> },
              { title: t("plugins.components"), width: 100, render: (_, row) => pluginComponentCount(row.definition.components) },
              { title: t("plugins.authorSource"), width: 164, render: (_, row) => <>{authorName(row.authorId)}
                <small className="ms-cell-note">{organizationName(row.source.organizationId)} {t("plugins.managedDsh")}</small></> },
              { title: t("plugins.checkResult"), width: 122, render: () => <Tag color="success">{t("plugins.packagePassedChecks")}</Tag> },
              { title: t("plugins.submitted"), width: 120, render: (_, row) => <TableDateTime value={row.submittedAt}/> },
              { title: t("common.actions"), width: 100, fixed: "right", render: (_, row) => <Button type="link" onClick={() => openReview(row.id)}>{t("plugins.reviewSubmission")}</Button> },
            ]}/>
        </div> }] : []),
    ]}/>
    {overlay?.type === "upload" && canUpload && <PluginUploadDrawer api={api} onClose={close}
      onPublished={() => { setTab("published"); void refresh(); }}/>}
    {overlay?.type === "review" && <PluginReviewDrawer key={overlay.id} id={overlay.id} api={api} authorName={authorName}
      organizationName={organizationName} onClose={close} onChanged={refreshLists} onPublished={() => { close(); setTab("published"); }}/>}
    {overlay?.type === "detail" && (shown ? <PluginDetailDrawer open={grant === undefined} key={overlay.id} api={api} entry={shown}
      author={releaseAuthor(shown)} onClose={close}
      readNotice={detail.error ? <Alert type="error" showIcon title={t("plugins.couldNotRefreshPluginDetails")} description={<FailureText failure={detail.error}/>}
        action={<Button loading={detail.isFetching} onClick={() => void detail.refetch()}>{t("common.retry")}</Button>}/>
        : detail.isFetching && <Alert type="info" showIcon title={t("plugins.loadingLatestPluginDetails")}/>}
      actions={permissions["plugin.grant"] && <Button disabled={!canChangeDetail} onClick={() => setGrant(shown)}>{t("common.access")}</Button>}
      versionActions={version => permissions["plugin.publish"] && <Button type="link" danger={!version.withdrawnAt} disabled={!canChangeDetail}
        onClick={() => setConfirmation({ entry: shown, action: { type: version.withdrawnAt ? "restore" : "withdraw", version } })}>
        {version.withdrawnAt ? t("common.restoreVersion") : t("plugins.unlistVersion")}
      </Button>}/>
      : <WorkDrawer open title={t("common.resourceDetails")} size={1080} footer={null} onClose={close}>
        {detail.isError ? <Alert type="error" showIcon title={t("plugins.couldNotLoadPluginDetails")} description={<FailureText failure={detail.error}/>}
          action={<Button loading={detail.isFetching} onClick={() => void detail.refetch()}>{t("common.retry")}</Button>}/> : <Spin aria-label={t("plugins.loadPluginDetails")}/>}
      </WorkDrawer>)}
    {overlay?.type === "history" && <PublicationHistoryDrawer api={api} entries={entries.data ?? []} onClose={close}/>}
    <OrganizationGrantDrawer checkDependencies api={api} path="/api/plugins" entry={grant} open={grant !== undefined} onClose={closeGrant} onSaved={refreshSavedGrant} description={<Alert type="info" showIcon title={t("plugins.bundleAccess")} description={t("plugins.grantsCoverAllBundleComponentsCurrent", { value: pluginComponentCount(grant ? currentPluginVersion(grant)?.definition.components : undefined) })}/>}/>
    {confirmation && <PluginAvailabilityDialog api={api} {...confirmation} refresh={refresh} onClose={() => setConfirmation(undefined)}/>}
  </section>;
}
