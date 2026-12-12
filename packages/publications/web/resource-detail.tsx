import { Alert, Button, Descriptions, Empty, Space, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { TableDateTime, WorkDrawer } from "@mothership/ui";
import { referenceLabel } from "../contracts";
import type { OrganizationIds, ResourceReference, SystemPublicationEvent, SystemPublicationOperation } from "../contracts";
import type { ResourcePageProps } from "./index";
import { resourceScopeLabel } from "./organization-grant";

type Api = ResourcePageProps["api"];

/** Shows both access paths. Audit history also retains the exact user IDs. */
export function OrganizationScope({ api, organizationIds, userIds, expanded }: { api: Api; organizationIds: OrganizationIds; userIds?: string[]; expanded?: boolean }) {
  const organizations = useQuery({ queryKey: ["organizations"], enabled: !!organizationIds?.length,
    queryFn: () => api<{ id: string; name: string }[]>("/api/organizations") });
  const names = new Map(organizations.data?.map(({ id, name }) => [id, name]));
  const groups = organizationIds?.length ? organizationIds.map(id => names.get(id) ?? id).join("、")
    : organizationIds === null || !userIds?.length ? resourceScopeLabel(organizationIds) : "";
  return <span style={{ overflowWrap: "anywhere" }}>{groups}{!!userIds?.length && <>
    {groups && " · "}{expanded ? "用户 ID " + userIds.join("、") : `指定 ${userIds.length} 位用户`}
  </>}</span>;
}

/** Displays referenced releases and drafts with their organization scopes. */
export function ResourceReferenceList({ api, references }: { api: Api; references: ResourceReference[] }) {
  return references.length ? <div className="ms-resource-references">{references.map(reference =>
    <div key={referenceLabel(reference).key} className="ms-resource-reference">
      <strong>{referenceLabel(reference).label}</strong>
      <div><OrganizationScope api={api} organizationIds={reference.organizationIds} userIds={reference.userIds}/></div>
    </div>)}</div> : <Typography.Text type="secondary">暂无引用。</Typography.Text>;
}

/** Shared resource detail shell; domain pages supply their own actions and tabs. */
export function SystemResourceDrawer({ title, subtitle, status, actions, onClose, children, open = true, dirty = false }: {
  title: ReactNode; subtitle?: ReactNode; status?: ReactNode; actions?: ReactNode; onClose: () => void; children: ReactNode; open?: boolean; dirty?: boolean;
}) {
  return <WorkDrawer open={open} size={1080} title="资源详情" onClose={onClose} className="ms-resource-drawer" footer={null} dirty={dirty}
    mask={{ closable: true }} closable={false} extra={close => <Button onClick={close}>返回列表</Button>}>
    <div className="ms-resource-detail-heading">
      <div className="ms-resource-detail-title">
        <Space wrap><Typography.Title level={4}>{title}</Typography.Title>{status}</Space>
        {subtitle && <div className="ms-cell-note">{subtitle}</div>}
      </div>
      {actions && <Space className="ms-resource-detail-actions" wrap>{actions}</Space>}
    </div>
    <div className="ms-resource-detail-content">{children}</div>
  </WorkDrawer>;
}

/** Read-only policy and impact summary shown before every resource publication. */
export function PublicationSummary({ api, organizationIds, userIds, checks, impact, enabled = true, availability }: {
  api: Api; organizationIds: OrganizationIds; userIds?: string[]; checks: ReactNode; impact?: ReactNode; enabled?: boolean; availability?: ReactNode;
}) {
  return <Descriptions size="small" column={1} items={[
    { key: "checks", label: "内容检查", children: checks },
    { key: "scope", label: "当前授权（只读）", children: <OrganizationScope api={api} organizationIds={organizationIds} userIds={userIds}/> },
    { key: "availability", label: "可用性", children: availability ?? (!enabled ? "资源保持停用；发布不会自动启用或授权。" : organizationIds?.length === 0 && !userIds?.length
      ? "当前无授权，发布后组织仍不可使用。" : "获授权的成员仍须具备全部固定依赖的使用权。") },
    { key: "impact", label: "影响", children: impact ?? "切换当前发布；已有版本与固定引用保持原内容。" },
  ]}/>;
}

const operationNames: Record<SystemPublicationOperation, string> = {
  create: "创建草稿", saveDraft: "保存草稿", copyDraft: "复制历史为草稿", publish: "发布版本", organizations: "调整使用授权",
  enabled: "调整启停状态", withdraw: "撤回版本", restore: "恢复版本", deleteDraft: "丢弃草稿", delete: "删除资源", audience: "迁移前调整范围", sourceUpdate: "发起上游资料修改",
};

/** Loads bounded resource audit history without exposing configuration contents. */
export function ResourceHistory({ api, path, resourceId }: { api: Api; path: string; resourceId: string }) {
  const events = useQuery({ queryKey: [path, resourceId, "history"], staleTime: 0,
    queryFn: () => api<SystemPublicationEvent[]>(`${path}/${resourceId}/history`) });
  if (events.isPending) return <Spin/>;
  if (events.error) return <Alert type="error" showIcon title={events.error.message}/>;
  if (!events.data?.length) return <Empty description="暂无操作记录"/>;
  return <Space orientation="vertical" size={12} className="ms-full-width">{events.data.map((event) =>
    <div key={event.id} className="ms-resource-history-entry"><TableDateTime value={event.at}/>
      <div>{event.operation === "enabled" && event.details?.enabled !== undefined
        ? event.details.enabled ? "启用资源" : "停用资源" : operationNames[event.operation]}
        {event.details?.versionNumber !== undefined ? ` · v${event.details.versionNumber}` : event.versionId ? ` · 版本 ${event.versionId}` : ""}
        {event.details?.draftRevision !== undefined && ` · 草稿 r${event.details.draftRevision}`}
        {event.details && "organizationIds" in event.details && <div className="ms-cell-note">调整后授权：<OrganizationScope api={api} organizationIds={event.details.organizationIds ?? null} userIds={event.details.userIds} expanded/></div>}
        <span className="ms-cell-note">{event.details?.actorEmail ?? `用户 ID：${event.userId}`}</span>
        {!event.details && <span className="ms-cell-note">历史记录未保存操作详情</span>}
      </div>
    </div>)}</Space>;
}
