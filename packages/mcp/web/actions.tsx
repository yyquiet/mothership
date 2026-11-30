import { Alert, Input, Modal, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { ResourceDependencyImpact, ResourceImpactProposal, ResourceReference } from "@mothership/publications/contracts";
import { DependencyImpactList, OrganizationScope, PublicationSummary, type ResourcePageProps } from "@mothership/publications/web";
import type { McpEntry } from "./config-fields";

const path = "/api/mcp";
type Api = ResourcePageProps["api"];

/** Captures the resource revision when an MCP action is requested. */
export type McpConfirmation = { title: string; text: string; url: string; method: string; revision: number; proposal?: ResourceImpactProposal;
  enabled?: boolean; copy?: boolean; publish?: boolean; stop?: string; remove?: boolean; deleteResource?: boolean };

/** Builds the same lifecycle confirmation for list and detail controls. */
export function mcpLifecycleConfirmation(entry: McpEntry, action: "toggle" | "delete"): McpConfirmation {
  const resource = `${path}/${entry.id}`;
  if (action === "delete") return { title: `删除 MCP · ${entry.name}`, deleteResource: true, method: "DELETE", url: resource,
    revision: entry.revision, text: "删除后全部版本和草稿将不可使用，清除服务凭据并结束运行会话。依赖此 MCP 的 Agent 将不可用；此操作无法恢复。" };
  return { title: entry.enabled ? "停用 MCP" : "启用 MCP", text: entry.enabled ? "停用后成员无法使用此 MCP 的所有版本。" : "原有版本按当前授权恢复使用。",
    revision: entry.revision, enabled: !entry.enabled, url: resource + "/enabled", method: "PATCH", proposal: entry.enabled ? { enabled: false } : undefined };
}

/** Displays Agent references and their organization scopes before a disruptive action. */
export function McpReferences({ api, rows }: { api: Api; rows: ResourceReference[] }) {
  return rows.length ? <div className="ms-mcp-stack">{rows.map(item => <div key={item.agentVersionId ?? item.agentId} className="ms-mcp-tool">
    <div><strong>{item.agentName} · {item.agentVersionNumber === null ? "草稿" : `v${item.agentVersionNumber}`}</strong><div>
      <OrganizationScope api={api} organizationIds={item.organizationIds}/></div></div></div>)}</div>
    : <Typography.Text type="secondary">暂无 Agent 引用。</Typography.Text>;
}

/** Loads references for the whole resource or one immutable version. */
export function useMcpReferences(api: Api, id: string, versionId?: string, enabled = true) {
  return useQuery({ queryKey: [path, id, "references", versionId], enabled,
    queryFn: () => api<ResourceReference[]>(`${path}/${id}/references${versionId ? "?versionId=" + versionId : ""}`) });
}

/** Confirms MCP actions after loading their dependency impact and resource references. */
export function McpActionDialog({ api, entry, action, publication, working, error, onClose, onConfirm }: {
  api: Api; entry: McpEntry; action: McpConfirmation; working: boolean; error: Error | null;
  publication?: { notes: string; setNotes: (value: string) => void; checks: string; canPublish: boolean; edit: () => void };
  onClose: () => void; onConfirm: () => void;
}) {
  const impact = useQuery({ queryKey: [path, entry.id, "impact", action.revision, action.proposal], enabled: !!action.proposal,
    queryFn: () => api<ResourceDependencyImpact[]>(`${path}/${entry.id}/impact`, "POST", { ...action.proposal, revision: action.revision }) });
  const refs = useMcpReferences(api, entry.id, action.stop, !!action.stop || !!action.deleteResource);
  const failure = error ?? impact.error ?? refs.error;
  const text = action.publish ? "确认发布" : action.copy ? "确认复制" : action.stop ? "确认结束会话" : "确认";
  return <Modal open title={action.title} okText={text} cancelText={action.publish ? "返回配置" : "取消"} confirmLoading={working}
    onOk={onConfirm} onCancel={() => { if (!working) action.publish && publication ? publication.edit() : onClose(); }} okButtonProps={{
      danger: !action.copy && !action.publish, disabled: (action.publish && !publication?.canPublish) || (!!action.proposal && (!impact.isSuccess || impact.isFetching)) || ((!!action.stop || !!action.deleteResource) && (!refs.isSuccess || refs.isFetching)) }}>
    <div className="ms-mcp-stack">
      <Typography.Text>{action.text}</Typography.Text>
      {action.publish && publication && <><PublicationSummary api={api} organizationIds={entry.organizationIds} enabled={entry.enabled} checks={publication.checks}
        impact="新请求使用新发布；既有会话和 Agent 固定引用继续使用各自的版本。"/>
        <label>更新说明（可选）<Input.TextArea aria-label="更新说明" value={publication.notes} maxLength={2000} rows={3} onChange={e => publication.setNotes(e.target.value)}/></label></>}
      {action.copy && entry.draft && <Alert type="warning" showIcon title="已有待发布草稿将被替换。"/>}
      {(action.stop || action.deleteResource) && <section><Typography.Title level={5}>相关 Agent</Typography.Title>
        {refs.isSuccess ? <McpReferences api={api} rows={refs.data}/> : "正在读取引用…"}</section>}
      {impact.data && <DependencyImpactList api={api} impacts={impact.data}/>}
      {failure && <Alert type="error" showIcon title={failure.message}/>}
    </div>
  </Modal>;
}
