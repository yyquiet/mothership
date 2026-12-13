import { Alert, Button, Input, Select, Space, Table, Typography, message } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { OrganizationScope } from "@mothership/publications/web";
import { usePermissions, PageHeader, type BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeServiceStatus } from "../contracts";
import { KnowledgeActionDialog, type KnowledgeAction } from "./actions";
import { LibraryCreateDrawer } from "./library-editor";
import { KnowledgeGrantDrawer } from "./grants";
import { AccessStatus, DocumentCounts, ServiceDrawer } from "./presentation";
import { filteredEntries, knowledgeName, knowledgePath } from "./view";
import { KnowledgeWorkspace, type KnowledgeTab } from "./workspace";
import "./knowledge.css";

/** Manages system libraries; organization filtering only selects authorization audiences. */
export function KnowledgePage({ api, detailTabs }: { api: BrowserApi; detailTabs?: (id: string) => { key:string; label:string; children:React.ReactNode }[] }) {
  const permissions = usePermissions();
  const client = useQueryClient();
  const [messages, messageHolder] = message.useMessage();
  const [search, setSearch] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [workspace, setWorkspace] = useState<{ id: string; tab: KnowledgeTab }>();
  const [creating, setCreating] = useState<"create" | "associate">();
  const [grant, setGrant] = useState<KnowledgeEntry>();
  const [pending, setPending] = useState<{ entry: KnowledgeEntry; action: KnowledgeAction }>();
  const [serviceOpen, setServiceOpen] = useState(false);
  const [nativeBusy, setNativeBusy] = useState(false);
  const [nativeError, setNativeError] = useState<string>();
  const service = useQuery({ queryKey: [knowledgePath, "service"], queryFn: () => api<KnowledgeServiceStatus>(`${knowledgePath}/service`) });
  const entries = useQuery({ queryKey: [knowledgePath], queryFn: () => api<KnowledgeEntry[]>(knowledgePath),
    refetchInterval: query => query.state.data?.some(entry => entry.maintenance || (entry.source?.documents?.processing ?? 0) > 0) ? 4000 : false });
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<{ id: string; name: string; active: boolean }[]>("/api/organizations") });
  const serviceConfigured = service.data?.configured === true;
  const serviceReady = serviceConfigured && service.data?.state === "ready";
  const nativeDisabled = !serviceReady || nativeBusy;
  const visible = filteredEntries(entries.data ?? [], search, organizationId);
  const reload = () => client.invalidateQueries({ queryKey: [knowledgePath] });
  useEffect(() => {
    // Native configuration may change while a platform form is open; never reset that form on focus.
    const focus = () => { void client.invalidateQueries({ queryKey: [knowledgePath] }); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [client]);
  async function openNative(id?: string) {
    if (nativeDisabled) return;
    const tab = window.open("about:blank", "_blank");
    if (!tab) { void messages.error("浏览器阻止打开新标签页。请允许弹出窗口后重试；当前输入已保留。"); return; }
    tab.opener = null;
    setNativeBusy(true);
    setNativeError(undefined);
    try {
      const { url } = await api<{ url: string }>(id ? `${knowledgePath}/${id}/native` : `${knowledgePath}/native`, "POST");
      const destination = new URL(url, window.location.href);
      if (!["http:", "https:"].includes(destination.protocol)) throw new Error("原生后台返回了无效跳转地址");
      tab.location.replace(destination.href);
    } catch (error) {
      tab.close();
      const text = error instanceof Error ? error.message : "无法进入原生后台";
      setNativeError(text);
      void messages.error(text);
    } finally { setNativeBusy(false); }
  }
  function open(id: string, tab: KnowledgeTab) { setWorkspace({ id, tab }); }
  return <section className="ms-page">
    {messageHolder}
    <PageHeader title="知识库" description="平台范围 · 全部组织。资料与高级配置由 WeKnora 管理，平台维护只读授权。"
      extra={<Space size={8} wrap>
        <Button onClick={() => setServiceOpen(true)}>服务状态</Button>
        {permissions["knowledge.write"] && permissions["knowledge.publish"] && <Button disabled={!serviceReady} onClick={() => setCreating("associate")}>关联已有库</Button>}
        {permissions["knowledge.write"] && permissions["knowledge.publish"] && <Button type="primary" disabled={!serviceReady} onClick={() => setCreating("create")}>新建知识库</Button>}
      </Space>}/>
    {service.error && <Alert className="knowledge-section" type="error" showIcon title={service.error.message}
      action={<Button onClick={() => void service.refetch()}>重试服务状态</Button>}/>}
    {service.data && service.data.state !== "ready" && <Alert className="knowledge-section" showIcon type={service.data.configured ? "error" : "info"}
      title={service.data.configured ? "知识库服务连接异常" : "知识库模块未启用"}
      description={service.data.message ?? (service.data.configured ? "上游配置、资料数量暂不可读。仍可停用访问、撤销授权或解除平台关联。" : "请先独立部署并配置知识库服务。主平台其他功能可继续使用。")}
      action={<Button onClick={() => setServiceOpen(true)}>查看状态</Button>}/>}
    {nativeError && <Alert className="knowledge-section" showIcon type="error" title={nativeError} closable onClose={() => setNativeError(undefined)}/>}
    <div className="ms-toolbar">
      <Input allowClear value={search} onChange={event => setSearch(event.target.value)} className="knowledge-search" aria-label="搜索知识库" placeholder="搜索上游名称、用途说明"/>
      <Select aria-label="按授权组织筛选" className="knowledge-organization-filter" value={organizationId} showSearch optionFilterProp="label"
        onChange={setOrganizationId} loading={organizations.isPending} options={[
          { value: "", label: "全部授权范围" }, ...(organizations.data ?? []).map(organization => ({ value: organization.id,
            label: organization.name + (organization.active ? "" : "（已停用）") })),
        ]}/>
      <Button onClick={() => void reload()} loading={entries.isFetching || service.isFetching}>刷新</Button>
      <Typography.Text type="secondary">组织筛选仅按授权对象过滤。</Typography.Text>
    </div>
    {organizations.error && <Alert className="knowledge-section" type="error" title="组织筛选清单读取失败" description={organizations.error.message}
      action={<Button onClick={() => void organizations.refetch()}>重试</Button>}/>}
    {entries.error && <Alert className="knowledge-section" type="error" showIcon title={entries.error.message}
      action={<Button onClick={() => void entries.refetch()}>重试</Button>}/>}
    <Table<KnowledgeEntry> rowKey="id" dataSource={visible} loading={entries.isPending} scroll={{ x: 1080 }}
      pagination={{ hideOnSinglePage: true }} locale={{ emptyText: entries.isError ? "知识库列表读取失败" : !serviceConfigured ? "知识库模块尚未启用" : search || organizationId ? "没有匹配的知识库" : "暂无平台知识库，可关联已有库或复制配置新建" }} columns={[
        { title: "知识库 / 用途说明", width: 300, render: (_, entry) => <>
          <Button className="knowledge-name" type="link" onClick={() => open(entry.id, "details")}>{knowledgeName(entry)}</Button>
          <div className="ms-cell-note knowledge-break">{entry.source?.description || (entry.upstreamStatus === "ready" ? "暂无说明" : "上游配置暂不可读")}</div>
        </> },
        { title: "资料状态", width: 220, render: (_, entry) => <DocumentCounts source={entry.source}/> },
        { title: "使用授权", width: 160, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: "平台访问", width: 150, render: (_, entry) => <AccessStatus entry={entry}/> },
        { title: "操作", width: 224, fixed: "right", render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => open(entry.id, "details")}>查看</Button>
          <Button type="link" onClick={() => open(entry.id, "documents")}>管理资料</Button>
          {permissions["knowledge.native"] && <Button type="link" disabled={nativeDisabled || entry.upstreamStatus !== "ready"} onClick={() => void openNative(entry.id)}>WeKnora ↗</Button>}
          {permissions["knowledge.grant"] && <Button type="link" disabled={!serviceConfigured} onClick={() => setGrant({ ...entry, name: knowledgeName(entry) })}>授权</Button>}
          {permissions["knowledge.enable"] && <Button type="link" danger={entry.enabled} disabled={!serviceConfigured || !entry.enabled && (!serviceReady || entry.upstreamStatus !== "ready" || entry.maintenance)}
            onClick={() => setPending({ entry, action: entry.enabled ? "disable" : "enable" })}>{entry.enabled ? "停用" : "启用"}</Button>}
        </Space> },
      ]}/>
    {workspace && <KnowledgeWorkspace detailTabs={detailTabs} key={workspace.id} api={api} resourceId={workspace.id} initialTab={workspace.tab}
      hidden={!!grant || !!creating} serviceConfigured={serviceConfigured} serviceReady={serviceReady} nativeDisabled={nativeDisabled}
      onClose={() => setWorkspace(undefined)} onGrant={entry => setGrant({ ...entry, name: knowledgeName(entry) })}
      onAction={(entry, action) => setPending({ entry, action })} onNative={id => void openNative(id)}/>}
    {creating && <LibraryCreateDrawer api={api} mode={creating} onClose={() => setCreating(undefined)} nativeDisabled={nativeDisabled} serviceReady={serviceReady}
      onNative={id => void openNative(id)} onSaved={entry => { setCreating(undefined); void reload(); open(entry.id, "documents"); }}/ >}
    {grant && <KnowledgeGrantDrawer api={api} entry={grant} onClose={() => setGrant(undefined)} serviceReady={serviceReady} configured={serviceConfigured}/>}
    {pending && <KnowledgeActionDialog api={api} entry={pending.entry} action={pending.action} onClose={() => setPending(undefined)}
      onUnlinked={id => { if (workspace?.id === id) setWorkspace(undefined); }}/ >}
    {serviceOpen && <ServiceDrawer service={service.data} error={service.error} loading={service.isPending} onRetry={() => void service.refetch()} onClose={() => setServiceOpen(false)}/>}
  </section>;
}
