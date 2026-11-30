import { WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Dropdown, Grid, Input, Modal, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { ResourceDependencyImpact, ResourceImpactProposal, ResourceReference, SystemVersion } from "@mothership/publications/contracts";
import { DependencyImpactList, OrganizationScope, PublicationSummary, ResourceHistory, SystemResourceDrawer, type ResourcePageProps } from "@mothership/publications/web";
import { TableDateTime } from "@mothership/ui";
import type { McpPublishedConfig, McpTestReport } from "../contracts";
import { currentMcpVersion, type McpEntry } from "./config-fields";
import { ConnectionDetails, TestStages, ToolList } from "./diagnostics";

const path = "/api/mcp";
type Api = ResourcePageProps["api"];
type Version = SystemVersion<McpPublishedConfig>;
type Confirmation = { title: string; text: string; url: string; method: string; revision: number; proposal?: ResourceImpactProposal;
  enabled?: boolean; copy?: boolean; publish?: boolean; stop?: string; remove?: boolean; deleteResource?: boolean };
type VersionRow = { id: string; version?: Version };

function References({ api, rows }: { api: Api; rows: ResourceReference[] }) {
  return rows.length ? <div className="ms-mcp-stack">{rows.map(item => <div key={item.agentVersionId ?? item.agentId} className="ms-mcp-tool">
    <div><strong>{item.agentName} · {item.agentVersionNumber === null ? "草稿" : `v${item.agentVersionNumber}`}</strong><div>
      <OrganizationScope api={api} organizationIds={item.organizationIds}/></div></div></div>)}</div>
    : <Typography.Text type="secondary">暂无 Agent 引用。</Typography.Text>;
}

function useReferences(api: Api, id: string, versionId?: string, enabled = true) {
  return useQuery({ queryKey: [path, id, "references", versionId], enabled,
    queryFn: () => api<ResourceReference[]>(`${path}/${id}/references${versionId ? "?versionId=" + versionId : ""}`) });
}

/** Runtime state is independent of the release pointer and of candidate test results. */
export function runtimeLabel(state?: McpTestReport["state"] | null, sessions = 0) {
  if (state === "running") return <Tag color="processing">正在诊断</Tag>;
  if (sessions) return <Tag color="success">运行中 · {sessions} 个会话</Tag>;
  if (state === "failed") return <Tag color="error">连接异常</Tag>;
  if (state === "passed") return <Tag color="success">最近连接正常</Tag>;
  return <Tag>按需启动 · 无会话</Tag>;
}

function Runtime({ version, current, report, sessions, busy, onCheck, onStop, picker }: {
  version: Version; current: boolean; report?: McpTestReport | null; sessions?: number; busy: boolean;
  onCheck: () => void; onStop: () => void; picker: React.ReactNode;
}) {
  const stdio = version.definition.transport === "stdio";
  return <div className="ms-mcp-stack">
    <Alert type="info" showIcon title="运行会话按组织、工作台和 MCP 版本隔离。每个 stdio 会话使用独立的平台工具沙盒。"/>
    <Space wrap>{picker}<Button onClick={onCheck} loading={busy} disabled={version.definition.transport === "unconfigured"}>{stdio ? "启动诊断 / 重新连接" : "检查连接"}</Button>
      <Button disabled={!sessions} onClick={onStop}>结束此版本运行会话</Button></Space>
    <div className="ms-resource-summary"><div>发布<strong>{version.withdrawnAt ? "已撤回" : current ? "当前发布" : "历史版本"} v{version.number}</strong></div>
      <div>运行<strong>{runtimeLabel(busy ? "running" : report?.state, sessions)}</strong></div><div>当前会话<strong>{sessions ?? "—"}</strong></div></div>
    <Descriptions column={1} items={[
      { key: "check", label: "最近检查", children: report ? new Date(report.updatedAt).toLocaleString() : "尚未检查" },
      { key: "scope", label: "隔离边界", children: "无需挂载成员 DSH 工作目录，诊断实例使用完毕后回收。" },
      { key: "retry", label: "重试状态", children: `${report?.retries ?? 0} 次诊断重试；不会自动重放业务工具调用。` },
      ...(stdio ? [{ key: "exit", label: "最近退出码", children: report?.process?.exitCode ?? "尚未收到退出码" }] : []),
      { key: "stop", label: "停止影响", children: "结束所选版本的现有会话。仍获授权的新请求可以重新连接。" },
    ]}/>
    {report && <TestStages result={report} running={busy}/>}
    {stdio && <section><Typography.Title level={5}>诊断记录 / 脱敏 stderr</Typography.Title>
      <pre className="ms-mcp-wrap">{report?.process?.stderr.join("\n") || "暂无进程错误记录。"}</pre></section>}
  </div>;
}

function ConfirmAction({ api, entry, action, notes, setNotes, working, error, onClose, onConfirm, checks, canPublish, edit }: {
  api: Api; entry: McpEntry; action: Confirmation; notes: string; setNotes: (value: string) => void; working: boolean;
  error: Error | null; onClose: () => void; onConfirm: () => void; checks: string; canPublish: boolean; edit: () => void;
}) {
  const impact = useQuery({ queryKey: [path, entry.id, "impact", action.revision, action.proposal], enabled: !!action.proposal,
    queryFn: () => api<ResourceDependencyImpact[]>(`${path}/${entry.id}/impact`, "POST", { ...action.proposal, revision: action.revision }) });
  const refs = useReferences(api, entry.id, action.stop, !!action.stop || !!action.deleteResource);
  const failure = error ?? impact.error ?? refs.error;
  const text = action.publish ? "确认发布" : action.copy ? "确认复制" : action.stop ? "确认结束会话" : "确认";
  return <Modal open title={action.title} okText={text} cancelText={action.publish ? "返回配置" : "取消"} confirmLoading={working}
    onOk={onConfirm} onCancel={() => { if (!working) action.publish ? edit() : onClose(); }} okButtonProps={{
      danger: !action.copy && !action.publish, disabled: (action.publish && !canPublish) || (!!action.proposal && (!impact.isSuccess || impact.isFetching)) || ((!!action.stop || !!action.deleteResource) && (!refs.isSuccess || refs.isFetching)) }}>
    <div className="ms-mcp-stack">
      <Typography.Text>{action.text}</Typography.Text>
      {action.publish && <><PublicationSummary api={api} organizationIds={entry.organizationIds} enabled={entry.enabled} checks={checks}
        impact="新请求使用新发布；既有会话和 Agent 固定引用继续使用各自的版本。"/>
        <label>更新说明（可选）<Input.TextArea aria-label="更新说明" value={notes} maxLength={2000} rows={3} onChange={e => setNotes(e.target.value)}/></label></>}
      {action.copy && entry.draft && <Alert type="warning" showIcon title="已有待发布草稿将被替换。"/>}
      {(action.stop || action.deleteResource) && <section><Typography.Title level={5}>相关 Agent</Typography.Title>
        {refs.isSuccess ? <References api={api} rows={refs.data}/> : "正在读取引用…"}</section>}
      {impact.data && <DependencyImpactList api={api} impacts={impact.data}/>}
      {failure && <Alert type="error" showIcon title={failure.message}/>}
    </div>
  </Modal>;
}

/** Five-tab MCP inspector. Version-specific mutations capture the selected version and resource revision. */
export function McpDetail({ api, entry, previewDraft, generation, close, edit, grant, open = true }: { api: Api; entry: McpEntry; previewDraft: boolean; generation: number;
  open?: boolean; close: () => void; edit: () => void; grant: () => void;
}) {
  const client = useQueryClient();
  const screens = Grid.useBreakpoint();
  const current = currentMcpVersion(entry);
  const [choice, select] = useState(previewDraft ? "draft" : undefined);
  const [tab, setTab] = useState(previewDraft ? "versions" : "config");
  useEffect(() => { if (previewDraft) { select("draft"); setTab("versions"); } }, [generation, previewDraft]);
  const [toolOpen, setToolOpen] = useState(false);
  const [history, setHistory] = useState(false), [notes, setNotes] = useState(""), [action, confirm] = useState<Confirmation>();
  const resource = path + "/" + entry.id;
  const draft = choice === "draft" && entry.draft || (!current && entry.draft) || undefined;
  const version = draft ? undefined : entry.versions.find(item => item.id === choice) ?? current;
  const config = draft?.definition ?? version?.definition;
  const versionName = draft ? "候选草稿" : version ? `${current?.id === version.id ? "当前发布" : "历史版本"} v${version.number}` : "未发布";
  const candidate = useQuery({ queryKey: [path, entry.id, "candidate", entry.draft?.revision], enabled: !!entry.draft,
    queryFn: () => api<McpTestReport | null>(resource + "/test"), refetchInterval: q => q.state.data?.state === "running" ? 1000 : false });
  const candidateResult = entry.draft && candidate.data?.revision === entry.draft.revision ? candidate.data : null;
  const passed = candidateResult?.state === "passed", tools = version?.definition.tools ?? (draft && passed ? candidateResult.tools : []);
  const versionPath = resource + "/versions/" + version?.id;
  const credentials = useQuery({ queryKey: [path, entry.id, version?.id, "credentials", entry.currentVersionId], enabled: !!version && tab === "config",
    queryFn: () => api<{ state: string }>(versionPath + "/credentials") });
  const sessions = useQuery({ queryKey: [path, entry.id, version?.id, "sessions"], enabled: !!version && tab === "runtime",
    queryFn: () => api<{ sessions: number }>(versionPath + "/sessions"), refetchInterval: 5000 });
  const diagnostic = useQuery({ queryKey: [path, entry.id, version?.id, "diagnostic"], enabled: !!version && tab === "runtime",
    queryFn: () => api<McpTestReport | null>(versionPath + "/diagnostic"), refetchInterval: q => q.state.data?.state === "running" ? 1000 : false });
  const check = useMutation({ mutationFn: (id: string) => api<McpTestReport>(resource + "/versions/" + id + "/diagnostic", "POST"),
    onSettled: (_r, _e, id) => client.invalidateQueries({ queryKey: [path, entry.id, id] }),
    onSuccess: (result, id) => { client.setQueryData([path, entry.id, id, "diagnostic"], result); void client.invalidateQueries({ queryKey: [path, "runtime-summary"] }); } });
  const refs = useReferences(api, entry.id, undefined, tab === "access" || tab === "versions");
  const change = useMutation({ mutationFn: (a: Confirmation) => api(a.url, a.method, a.stop ? undefined : { revision: a.revision, ...(a.enabled !== undefined ? { enabled: a.enabled } : {}), ...(a.publish ? { notes } : {}) }),
    onSuccess: async (_, a) => {
      if (a.deleteResource || (a.remove && !entry.versions.length)) close();
      await client.invalidateQueries({ queryKey: [path] });
      if (a.publish) { select(undefined); setNotes(""); setTab("config"); }
      if (a.copy) { select("draft"); setNotes(""); setTab("versions"); }
      confirm(undefined);
    } });
  const ask = (next: Omit<Confirmation, "revision">) => { change.reset(); confirm({ ...next, revision: entry.revision }); };
  const checkVersion = () => {
    if (!version) { edit(); return; }
    setTab("runtime"); check.mutate(version.id);
  };
  const refView = refs.error ? <Alert type="error" title={refs.error.message}/> :
    refs.data ? <References api={api} rows={refs.data}/> : <Typography.Text>正在读取引用…</Typography.Text>;
  const options = [...(entry.draft ? [{ value: "draft", label: "候选草稿" }] : []),
    ...entry.versions.map(item => ({ value: item.id, label: `v${item.number} · ${item.withdrawnAt ? "已撤回" : item.id === current?.id ? "当前发布" : "历史版本"}` }))];
  const picker = <Select aria-label="选择预览版本" value={draft ? "draft" : version?.id} options={options} onChange={select} style={{ minWidth: 160 }}/>;
  const busy = (check.isPending && check.variables === version?.id) || diagnostic.data?.state === "running";
  const versions: VersionRow[] = [...entry.draft ? [{ id: "draft" }] : [], ...entry.versions.map(version => ({ id: version.id, version }))];
  const checks = passed ? `候选修订 ${entry.draft?.revision} 已通过握手和工具发现，发现 ${candidateResult.tools.length} 个工具。` : "请先在配置弹窗测试当前候选。";
  return <SystemResourceDrawer open={open && !history && !toolOpen} title={draft?.name ?? version?.name ?? entry.name} subtitle={(config && "description" in config && config.description) || entry.key}
    status={<Space wrap><Tag color={draft ? "warning" : version?.withdrawnAt ? "error" : "success"}>{versionName}{version?.withdrawnAt ? " · 已撤回" : ""}</Tag>
      {!entry.enabled && <Tag>已停用</Tag>}</Space>}
    actions={<Space wrap><Button onClick={edit}>编辑配置</Button><Button loading={busy} disabled={version?.definition.transport === "unconfigured"} onClick={checkVersion}>检查连接</Button>
      <Dropdown trigger={["click"]} menu={{ items: [{ key: "toggle", label: entry.enabled ? "停用资源" : "启用资源" }, { key: "delete", label: "删除 MCP", danger: true }, { key: "history", label: "操作记录" }], onClick: ({ key }) => {
        if (key === "history") setHistory(true);
        else if (key === "delete") ask({ title: `删除 MCP · ${entry.name}`, deleteResource: true, method: "DELETE", url: resource,
          text: "删除后全部版本和草稿将不可使用，清除服务凭据并结束运行会话。依赖此 MCP 的 Agent 将不可用；此操作无法恢复。" });
        else { change.reset(); confirm({ title: entry.enabled ? "停用 MCP" : "启用 MCP", text: entry.enabled ? "停用后成员无法使用此 MCP 的所有版本。" : "原有版本按当前授权恢复使用。",
          revision: entry.revision, enabled: !entry.enabled, url: resource + "/enabled", method: "PATCH", proposal: entry.enabled ? { enabled: false } : undefined }); }
      } }}><Button>更多</Button></Dropdown></Space>} onClose={close}>
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "config", label: "连接配置", children: <div className="ms-mcp-stack">{picker}
        {entry.draft && <Alert type={draft ? "warning" : "info"} showIcon title={draft ? `正在查看候选草稿，线上为${current ? " v" + current.number : "尚未发布"}。` : "另有待发布候选，当前展示已发布连接。"}
          action={<Button type="link" disabled={!!draft && !current} onClick={() => select(draft ? current?.id : "draft")}>{draft ? "查看当前发布" : "查看草稿"}</Button>}/>}
        {credentials.data?.state === "unavailable" && <Alert type="error" showIcon title="此版本的私密配置已撤销或不可用。复制后需重新填写，恢复版本不会恢复密钥。"/>}
        {credentials.data?.state === "replaced" && <Alert type="warning" showIcon title="此版本的部分敏感值已在当前发布中更换或移除。复制时需要重新填写，原测试只保留为历史记录。"/>}
        {config && <ConnectionDetails config={config}/>}<section><Typography.Title level={5}>最近测试</Typography.Title>
          {draft ? candidateResult ? <TestStages result={candidateResult}/> : <Tag color="warning">候选未测试</Tag> :
            version?.definition.transport === "unconfigured" ? <Tag>历史版本未记录测试结果</Tag> : <Tag color="success">发布时连接、初始化与工具发现通过</Tag>}
          <p>连接检查只进行握手和工具发现。已发布版本可在「运行与诊断」查看最近的连接结果。</p></section></div> },
      { key: "tools", label: `工具 · ${tools.length}`, children: <ToolList tools={tools} onOpenChange={setToolOpen}/> },
      { key: "runtime", label: "运行与诊断", children: version ? <div className="ms-mcp-stack">
        {(diagnostic.error ?? sessions.error ?? (check.variables === version.id ? check.error : null)) && <Alert type="error"
          title={(diagnostic.error ?? sessions.error ?? check.error)?.message}/>}
        <Runtime version={version} current={version.id === current?.id} report={diagnostic.data} sessions={sessions.data?.sessions} busy={busy}
          picker={picker} onCheck={checkVersion} onStop={() => ask({ title: `结束运行会话 · v${version.number}`, stop: version.id,
            text: `将结束 v${version.number} 的现有运行会话（当前 ${sessions.data?.sessions ?? 0} 个）。正在使用的任务可能中断，仍获授权的新请求可以重新连接。`,
            url: versionPath + "/sessions", method: "DELETE" })}/></div> :
          <div className="ms-mcp-stack">{picker}<Alert type="info" title="候选草稿使用配置弹窗中的测试，不参与发布版本运行统计。"/></div> },
      { key: "versions", label: "版本与草稿", children: <div className="ms-mcp-stack">
        <Alert type="info" showIcon title="查看版本不会切换线上连接。复制的候选需重新测试并发布。"/>
        <Table<VersionRow> rowKey="id" pagination={false} dataSource={versions} scroll={{ x: 850 }} columns={[
          { title: "版本 / 状态", width: 115, render: (_, row) => row.version ? <div>v{row.version.number}<div><Tag>{row.version.withdrawnAt ? "已撤回" : row.id === current?.id ? "当前发布" : "历史版本"}</Tag></div></div> : <Tag color="warning">待发布草稿</Tag> },
          { title: "内容摘要", width: 140, render: (_, row) => row.version ? `${row.version.definition.transport.toUpperCase()} · ${row.version.definition.tools.length} 个工具` : <>{entry.draft?.definition.transport.toUpperCase()} · {passed ? "测试通过" : "待测试"}</> },
          { title: "更新说明", width: 145, render: (_, row) => row.version?.notes || "—" },
          { title: "引用 / 发布时间", width: 142, render: (_, row) => row.version ? <div>
            {refs.data && <Typography.Text type="secondary">{refs.data.filter(ref => ref.dependencyVersionIds?.includes(row.id)).length} 个 Agent 版本 / 草稿</Typography.Text>}
            <TableDateTime value={row.version.publishedAt}/></div> : "尚未发布" },
          { title: "操作", width: screens.sm ? 220 : 116, fixed: "right", render: (_, row) => <Space wrap size={8}>
            <Button type="link" onClick={() => { select(row.id); setTab("config"); }}>查看内容</Button>
            {row.version ? <><Button type="link" disabled={!!row.version.withdrawnAt || row.version.definition.transport === "unconfigured"} onClick={() => ask({
              title: `复制 v${row.version!.number} 为草稿`, text: "复制后必须重新测试。已更换或移除的历史私密值需要重新填写。", copy: true,
              url: resource + "/versions/" + row.id + "/copy-draft", method: "POST" })}>复制为草稿</Button>
              <Button type="link" danger={!row.version.withdrawnAt} onClick={() => { const restored = !!row.version!.withdrawnAt;
                ask({ title: (restored ? "恢复" : "撤回") + " v" + row.version!.number, text: restored ? "恢复此版本的可用性，不切换当前发布或更换凭据。" : "成员将无法继续使用此版本。",
                  proposal: restored ? undefined : { withdrawnVersionId: row.id }, url: resource + "/versions/" + row.id + (restored ? "/restore" : ""), method: restored ? "POST" : "DELETE" }); }}>
                {row.version.withdrawnAt ? "恢复版本" : "撤回版本"}</Button></> : <>
              <Button type="link" onClick={() => ask({ title: "检查并发布 MCP", publish: true, text: "确认候选修订、组织授权和发布影响。", url: resource + "/publish", method: "POST" })}>检查并发布</Button>
              <Button type="link" danger onClick={() => ask({ title: entry.versions.length ? "丢弃草稿" : "删除未发布资源", remove: true,
                deleteResource: !entry.versions.length,
                text: entry.versions.length ? "丢弃本次候选配置，保留发布版本。" : "删除此资源、候选配置及服务凭据，并结束连接测试；此操作无法恢复。",
                url: resource + (entry.versions.length ? "/draft" : ""), method: "DELETE" })}>
                {entry.versions.length ? "丢弃草稿" : "删除未发布资源"}</Button></>}</Space> },
        ]}/><Typography.Title level={5}>版本引用</Typography.Title>{refView}</div> },
      { key: "access", label: "授权与引用", children: <div className="ms-mcp-stack"><Descriptions column={1} items={[
        { key: "scope", label: "组织授权", children: <Space wrap><OrganizationScope api={api} organizationIds={entry.organizationIds}/><Button type="link" onClick={grant}>修改授权</Button></Space> },
        { key: "policy", label: "默认规则", children: "新资源默认无授权。全部组织包含以后新增的启用组织。" },
        { key: "state", label: "资源状态", children: <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? "已启用" : "已停用"}</Tag> },
        { key: "impact", label: "撤权影响", children: "收窄授权前会列出失权组织和受影响的 Agent 引用。" },
      ]}/><Typography.Title level={5}>当前引用{refs.data ? " · " + refs.data.length : ""}</Typography.Title>{refView}</div> },
    ]}/>
    {action && <ConfirmAction api={api} entry={entry} action={action} notes={notes} setNotes={setNotes} checks={checks} canPublish={passed}
      working={change.isPending} error={change.error} onConfirm={() => change.mutate(action)} onClose={() => confirm(undefined)}
      edit={() => { confirm(undefined); edit(); }}/>}
    <WorkDrawer open={history} title="操作记录" onClose={() => setHistory(false)} footer={<Button onClick={() => setHistory(false)}>关闭</Button>}>
      {history && <ResourceHistory api={api} path={path} resourceId={entry.id}/>}</WorkDrawer>
  </SystemResourceDrawer>;
}
