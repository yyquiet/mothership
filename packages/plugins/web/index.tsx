import { pluginComponentCount } from "../components";
import { Alert, Button, Empty, Select, Space, Spin, Table, Tabs, Tag, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { OrganizationGrantDrawer, OrganizationScope, ResourceHistory } from "@mothership/publications/web";
import { ArrowUpOutlined, usePermissions, PageHeader, TableDateTime, WorkDrawer, type BrowserApi } from "@mothership/ui";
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
  const [selected, setSelected] = useState<string>();
  const id = selected ?? entries[0]?.id;
  return <WorkDrawer open title="操作记录" size={680} onClose={onClose} footer={null}>
    {id ? <Space orientation="vertical" size={16} className="ms-full-width">
      <Select className="ms-full-width" aria-label="选择插件查看发布记录" value={id} onChange={setSelected}
        options={entries.map(entry => ({ value: entry.id, label: entry.name }))}/>
      <ResourceHistory api={api} path={pluginPath} resourceId={id}/>
    </Space> : <Empty description="暂无插件发布记录"/>}
  </WorkDrawer>;
}

/** Platform plugin publication management. The caller supplies the current account and query scope. */
export function PluginsPage({ api }: { api: BrowserApi }) {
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
  const authorName = (id: string) => namesByUser.get(id) || (users.isFetching ? "加载作者…" : "未知作者");
  const organizationName = (id: string) => namesByOrganization.get(id) || (organizations.isPending ? "加载来源组织…" : "未知组织");
  function releaseAuthor(entry: PluginEntry) {
    const id = authorsByVersion.get(entry.currentVersionId);
    return id ? authorName(id) : "未知";
  }
  const close = () => setOverlay(undefined);
  const openUpload = () => setOverlay({ type: "upload" });
  const openDetail = (id: string) => setOverlay({ type: "detail", id });
  const openReview = (id: string) => setOverlay({ type: "review", id });
  const refresh = () => client.invalidateQueries({ queryKey: [pluginPath] });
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
    <PageHeader title="插件中心" description="平台范围 · 全部组织" extra={<Space wrap>
      <Button disabled={entries.isPending || entries.isError} onClick={() => setOverlay({ type: "history" })}>操作记录</Button>
      {canUpload && <Button type="primary" icon={<ArrowUpOutlined/>} onClick={openUpload}>上传插件</Button>}
    </Space>}/>
    {(users.error || organizations.error) && <Alert type="warning" showIcon title="作者或组织名称读取失败"
      action={<Button onClick={() => { if (users.error) void users.refetch(); if (organizations.error) void organizations.refetch(); }}>重试</Button>}/>}
    {submissions.error && <Alert type="error" showIcon title="投稿列表读取失败" description={submissions.error.message}
      action={<Button loading={submissions.isFetching} onClick={() => void submissions.refetch()}>重试</Button>}/>}
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "published", label: "已发布插件", children: <div className="plugin-list-panel">
        <Typography.Text type="secondary">每行管理一个整包。使用授权作用于整个 Bundle 的全部组件及可用版本。</Typography.Text>
        <p className="plugin-scroll-hint ms-cell-note">表格可左右滑动，操作固定在右侧。</p>
        {entries.error && <Alert type="error" showIcon title="已发布插件读取失败" description={entries.error.message}
          action={<Button loading={entries.isFetching} onClick={() => void entries.refetch()}>重试</Button>}/>}
        <Table<PluginEntry> className="plugin-directory-table" rowKey="id" dataSource={entries.data} loading={entries.isFetching} tableLayout="fixed" scroll={{ x: 1200 }} pagination={{ hideOnSinglePage: true }}
          locale={{ emptyText: entries.isError ? "列表读取失败" : <Empty description="还没有已发布插件"><Space wrap>
            {canUpload && <Button type="link" onClick={openUpload}>上传插件包</Button>}
            {permissions["plugin.review"] && <Button onClick={() => setTab("pending")}>查看待审核</Button>}
          </Space></Empty> }}
          columns={[
            { title: "插件", width: 280, render: (_, entry) => <div className="plugin-table-identity">
              <Button type="link" className="plugin-name-link" onClick={() => openDetail(entry.id)}>{entry.name}</Button>
              <small className="ms-cell-note plugin-break">{currentPluginVersion(entry)?.definition.packageName}</small>
            </div> },
            { title: "当前发布", width: 148, render: (_, entry) => {
              const version = currentPluginVersion(entry);
              return version ? <><strong>v{version.definition.packageVersion}</strong>
                <small className="ms-cell-note">{version.definition.adminUpload ? "管理员上传" : "投稿作者 · " + releaseAuthor(entry)}</small></> : "—";
            } },
            { title: "包含组件", width: 100, render: (_, entry) => <Button type="link" onClick={() => openDetail(entry.id)}>{pluginComponentCount(currentPluginVersion(entry)?.definition.components)}</Button> },
            { title: "上架状态", width: 150, render: (_, entry) => <PluginPublicationStatus entry={entry}/> },
            { title: "使用授权", width: 136, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
            { title: "发布时间", width: 120, render: (_, entry) => <TableDateTime value={currentPluginVersion(entry)?.publishedAt}/> },
            { title: "操作", width: 144, fixed: "right", render: (_, entry) => <Space size={8} wrap>
              <Button type="link" onClick={() => openDetail(entry.id)}>查看</Button>
              {permissions["plugin.grant"] && <Button type="link" disabled={!canChangeList} onClick={() => setGrant(entry)}>授权</Button>}
              {permissions["plugin.enable"] && <Button type="link" danger={entry.enabled} disabled={!canChangeList}
                onClick={() => setConfirmation({ entry, action: { type: entry.enabled ? "disable" : "enable" } })}>
                {entry.enabled ? "停用" : "上架"}
              </Button>}
            </Space> },
          ]}/>
        {Boolean(entries.data?.length) && <Typography.Text type="secondary">明确失权后，受管插件在工作台下一次成功同步时停用，已安装文件保留。</Typography.Text>}
      </div> },
      ...(permissions["plugin.review"] ? [{ key: "pending", label: <Space size={6}>待审核{pending.length > 0 && <Tag color="warning">{pending.length}</Tag>}</Space>,
        children: <div className="plugin-list-panel">
          <Typography.Text type="secondary">成员从工作台提交的插件在这里逐版审核。管理员直接发布的版本不进入此列表。</Typography.Text>
          <p className="plugin-scroll-hint ms-cell-note">表格可左右滑动，操作固定在右侧。</p>
          <Table<PluginSubmission> className="plugin-directory-table" rowKey="id" dataSource={pending} loading={submissions.isFetching} tableLayout="fixed" scroll={{ x: 1100 }}
            pagination={{ hideOnSinglePage: true }} locale={{ emptyText: submissions.error ? "列表读取失败" : <Empty description="当前没有待审投稿"/> }}
            columns={[
              { title: "投稿插件", width: 280, render: (_, row) => <div className="plugin-table-identity"><strong>{row.name}</strong><small className="ms-cell-note plugin-break">{row.packageName}</small></div> },
              { title: "版本", width: 112, render: (_, row) => <><strong>v{row.packageVersion}</strong>
                <small className="ms-cell-note">{row.resourceId ? "更新已有插件" : "首次上架"}</small></> },
              { title: "包含组件", width: 100, render: (_, row) => pluginComponentCount(row.definition.components) },
              { title: "作者 / 来源", width: 164, render: (_, row) => <>{authorName(row.authorId)}
                <small className="ms-cell-note">{organizationName(row.source.organizationId)} · 托管 DSH</small></> },
              { title: "检查结果", width: 122, render: () => <Tag color="success">整包检查通过</Tag> },
              { title: "投稿时间", width: 120, render: (_, row) => <TableDateTime value={row.submittedAt}/> },
              { title: "操作", width: 100, fixed: "right", render: (_, row) => <Button type="link" onClick={() => openReview(row.id)}>审阅投稿</Button> },
            ]}/>
        </div> }] : []),
    ]}/>
    {overlay?.type === "upload" && canUpload && <PluginUploadDrawer api={api} onClose={close}
      onPublished={() => { setTab("published"); void refresh(); }}/>}
    {overlay?.type === "review" && <PluginReviewDrawer key={overlay.id} id={overlay.id} api={api} authorName={authorName}
      organizationName={organizationName} onClose={close} onChanged={refreshLists} onPublished={() => { close(); setTab("published"); }}/>}
    {overlay?.type === "detail" && (shown ? <PluginDetailDrawer open={grant === undefined} key={overlay.id} api={api} entry={shown}
      author={releaseAuthor(shown)} onClose={close}
      readNotice={detail.error ? <Alert type="error" showIcon title="插件详情刷新失败" description={detail.error.message}
        action={<Button loading={detail.isFetching} onClick={() => void detail.refetch()}>重试</Button>}/>
        : detail.isFetching && <Alert type="info" showIcon title="正在读取最新插件详情"/>}
      actions={permissions["plugin.grant"] && <Button disabled={!canChangeDetail} onClick={() => setGrant(shown)}>使用授权</Button>}
      versionActions={version => permissions["plugin.publish"] && <Button type="link" danger={!version.withdrawnAt} disabled={!canChangeDetail}
        onClick={() => setConfirmation({ entry: shown, action: { type: version.withdrawnAt ? "restore" : "withdraw", version } })}>
        {version.withdrawnAt ? "恢复版本" : "下架版本"}
      </Button>}/>
      : <WorkDrawer open title="资源详情" size={1080} footer={null} onClose={close}>
        {detail.isError ? <Alert type="error" showIcon title="插件详情读取失败" description={detail.error.message}
          action={<Button loading={detail.isFetching} onClick={() => void detail.refetch()}>重试</Button>}/> : <Spin aria-label="加载插件详情"/>}
      </WorkDrawer>)}
    {overlay?.type === "history" && <PublicationHistoryDrawer api={api} entries={entries.data ?? []} onClose={close}/>}
    <OrganizationGrantDrawer checkDependencies api={api} path="/api/plugins" entry={grant} open={grant !== undefined} onClose={closeGrant} onSaved={refreshSavedGrant} description={<Alert type="info" showIcon title="整包授权" description={`授权涵盖该 Bundle 的全部组件（当前发布：${pluginComponentCount(grant ? currentPluginVersion(grant)?.definition.components : undefined)}），并作用于全部可用版本。固定企业资源仍需独立授权。`}/>}/>
    {confirmation && <PluginAvailabilityDialog api={api} {...confirmation} refresh={refresh} onClose={() => setConfirmation(undefined)}/>}
  </section>;
}
