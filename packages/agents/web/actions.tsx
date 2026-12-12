import { usePermissions } from "@mothership/ui";
import { Alert, Button, Input, Modal, Space, Spin, Tag, Typography, theme } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ResourceDependencyImpact } from "@mothership/publications/contracts";
import { useGrantCheck, DependencyWarnings, DependencyImpactList, OrganizationScope, PublicationSummary, type ResourcePageProps } from "@mothership/publications/web";
import type { AgentVersion } from "./details";
import type { AgentEntry } from "./editor";
import { findUnavailableDependencies, type AgentDependencyCatalog } from "./dependencies";
import { canConfirmAgentImpact } from "./impact";
import { DependencyChanges } from "./presentation";

export type AgentAction = { type: "publish" | "discard" | "delete" | "history" } | { type: "enabled"; enabled: boolean } |
  { type: "copy" | "withdraw" | "restore"; version: AgentVersion };

const actionTitle = (action: AgentAction, entry: AgentEntry) => {
  switch (action.type) {
    case "publish": return "发布前确认";
    case "copy": return "复制为草稿";
    case "discard": return entry.versions.length ? "丢弃草稿" : "删除未发布资源";
    case "delete": return "删除 Agent";
    case "enabled": return action.enabled ? "启用资源" : "停用资源";
    case "restore": return "恢复版本";
    case "withdraw": return "撤回版本";
  }
};

/** Confirms each Agent lifecycle action against the observed resource revision. */
export function AgentActionModal({ api, path, entry, action, catalog, initialNotes, onClose, onBack, onSaved }: {
  api: ResourcePageProps["api"]; path: string; entry: AgentEntry; action: AgentAction; catalog: AgentDependencyCatalog;
  initialNotes?: string; onClose: () => void; onBack: (notes: string) => void;
  onSaved: (result: unknown) => void | Promise<void>;
}) {
  const permissions = usePermissions();
  const { token } = theme.useToken();
  const base = `${path}/${entry.id}`;
  const publishing = action.type === "publish";
  const [notes, setNotes] = useState(initialNotes ?? "");
  const check = useQuery({
    queryKey: [path, entry.id, "publish-check", entry.revision], enabled: publishing, staleTime: 0,
    queryFn: () => api<{ issues: string[]; dependencyWarnings?: string[] }>(base + "/publish-check"),
  });
  const mutation = useMutation({
    mutationFn: async () => {
      const body = { revision: entry.revision };
      switch (action.type) {
        case "publish": return api(base + "/publish", "POST", { ...body, notes });
        case "discard": return api(base + "/draft", "DELETE", body);
        case "delete": return api(base, "DELETE", body);
        case "enabled": return api(base + "/enabled", "PATCH", { ...body, enabled: action.enabled });
        case "withdraw": return api(`${base}/versions/${action.version.id}`, "DELETE", body);
        case "restore": return api(`${base}/versions/${action.version.id}/restore`, "POST", body);
        case "copy": return api(`${base}/versions/${action.version.id}/copy-draft`, "POST", body);
      }
    },
    onSuccess: onSaved,
  });
  const title = actionTitle(action, entry);
  const pending = mutation.isPending;
  const disable = action.type === "enabled" && !action.enabled;
  const needsImpact = disable || action.type === "delete" || action.type === "withdraw";
  const proposal = action.type === "withdraw" ? { withdrawnVersionId: action.version.id } : { enabled: false };
  const impact = useQuery({ queryKey: [path, entry.id, "impact", action.type, entry.revision, proposal], enabled: needsImpact, staleTime: 0, refetchOnMount: "always", retry: false,
    queryFn: () => api<ResourceDependencyImpact[]>(base + "/impact", "POST", { ...proposal, revision: entry.revision }) });
  const activeVersions = entry.versions.filter(({ withdrawnAt }) => !withdrawnAt);
  const impacted = action.type === "withdraw" ? [action.version] : disable || action.type === "delete" ? activeVersions : [];
  const reactivating = action.type === "restore" ? [action.version]
    : action.type === "enabled" && action.enabled ? activeVersions : [];
  const recheck = reactivating.length > 0;
  const grants = useGrantCheck(api, base, entry.revision, recheck, action.type === "restore" ? action.version.id : undefined);
  // Only structural failures block reactivation. Audience gaps are advisory.
  const issues = [...new Set(reactivating.flatMap(({ definition }) => findUnavailableDependencies(definition, catalog)))];
  const publishIssues = check.data?.issues ?? [];
  const publishBlocked = publishing && (!check.data || check.isFetching || !!check.error || !!publishIssues.length);
  const blocked = publishBlocked || recheck && (!grants.isSuccess || grants.isFetching) || issues.length > 0 || !canConfirmAgentImpact(needsImpact, impact);
  const draft = entry.draft?.definition;
  // Match AntD's confirmation layer: a sibling detail drawer may mount after this dialog.
  return <Modal open zIndex={token.zIndexPopupBase + 1000} title={`${title} · ${entry.name}${"version" in action ? ` · v${action.version.number}` : ""}`}
    onCancel={() => { if (!pending) publishing ? onBack(notes) : onClose(); }} closable={!pending} confirmLoading={pending}
    okText={publishing ? "确认发布" : title} cancelText={publishing && permissions["agent.write"] ? "返回继续编辑" : "取消"}
    okButtonProps={{ danger: disable || action.type === "discard" || action.type === "delete" || action.type === "withdraw", disabled: blocked }}
    onOk={() => { if (!blocked) mutation.mutate(); }}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {mutation.error && <Alert type="error" showIcon title={mutation.error.message}/>}
      {recheck && <DependencyWarnings check={grants}/>}
      {publishing && <>
        <DependencyWarnings warnings={check.data?.dependencyWarnings}/>
        {check.error && <Alert type="error" showIcon title={check.error.message}
          action={<Button size="small" onClick={() => void check.refetch()}>重试检查</Button>}/>}
        {publishIssues.length > 0 && <Alert type="warning" showIcon title="发布检查未通过" description={<>
          <ul className="agent-change-list">{publishIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
          <div>草稿已保留，可返回继续编辑。</div>
        </>}/>}
        <PublicationSummary api={api} organizationIds={entry.organizationIds} userIds={entry.userIds} enabled={entry.enabled}
          checks={<Space wrap>{check.isFetching ? <Spin size="small"/> : <Tag color={publishBlocked ? "error" : "success"}>
            {publishBlocked ? "未通过" : "通过"}
          </Tag>}系统指令与固定依赖版本</Space>}
          impact="切换当前发布。新会话使用新版本，已有会话保留原设置。"/>
        {draft?.pins && draft.previousPins && <Alert type="info" title="依赖版本更新"
          description={<DependencyChanges previousPins={draft.previousPins} pins={draft.pins} catalog={catalog}/>}/>}
        <label htmlFor="agent-publish-notes" className="agent-publication-notes">
          <Typography.Text strong>更新说明（可选）</Typography.Text>
          <Input.TextArea id="agent-publish-notes" value={notes} onChange={(event) => setNotes(event.target.value)}
            disabled={pending} maxLength={2000} showCount rows={3} placeholder="写下本次版本的主要变更"/>
        </label>
      </>}
      {needsImpact && (impact.isPending || impact.fetchStatus !== "idle"
        ? <Space><Spin size="small"/>正在读取影响预览…</Space>
        : impact.error ? <Alert type="error" showIcon title={impact.error.message}
          action={<Button size="small" onClick={() => void impact.refetch()}>重试影响预览</Button>}/>
          : impact.data.length ? <DependencyImpactList api={api} impacts={impact.data}/>
            : <Typography.Text type="secondary">没有受影响的插件引用。</Typography.Text>)}
      {impacted.length > 0 && <Alert type="warning" showIcon title="受影响的 Agent 版本与组织" description={<>
        <div>{impacted.map(({ number }) => `v${number}`).join("、")}</div>
        <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>
      </>}/>}
      {issues.length > 0 && <Alert type="warning" showIcon title="依赖检查未通过"
        description={<ul className="agent-change-list">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}/>}
      {action.type === "discard" && <Typography.Text>{entry.versions.length
        ? "丢弃当前草稿后，可从历史版本重新复制一份草稿。"
        : "此资源从未发布，删除后草稿配置无法恢复。"}</Typography.Text>}
      {action.type === "delete" && <Alert type="warning" showIcon title="删除后无法恢复" description={<>
        <p>删除「{entry.name}」后，其草稿和全部 {entry.versions.length} 个发布版本立即停止授权，组织成员无法继续使用此 Agent。</p>
        <p>历史版本与审计记录保留。关联的 Skill 和 MCP 继续独立保留。</p>
      </>}/>}
      {action.type === "copy" && <>
        <Typography.Text>复制 v{action.version.number} 的指令和固定依赖为草稿。</Typography.Text>
        {entry.draft && <Alert type="warning" showIcon title="已有草稿将被替换"/>}
      </>}
      {action.type === "enabled" && action.enabled && !issues.length && <Typography.Text>启用时检查有效发布版本的固定依赖及组织覆盖。</Typography.Text>}
      {disable && <Typography.Text>停用后，组织成员将无法在工作台使用此 Agent。</Typography.Text>}
      {action.type === "restore" && !issues.length && <Typography.Text>核对固定依赖和组织覆盖后，恢复 v{action.version.number} 的可用状态。</Typography.Text>}
      {action.type === "withdraw" && <Typography.Text>撤回 v{action.version.number} 将中止该版本的后续授权访问。</Typography.Text>}
    </Space>
  </Modal>;
}
