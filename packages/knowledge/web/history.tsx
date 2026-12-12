import { Alert, Button, Empty, Space, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { OrganizationScope } from "@mothership/publications/web";
import { TableDateTime, type BrowserApi } from "@mothership/ui";
import type { SystemPublicationEvent } from "@mothership/publications/contracts";
import { KnowledgeOperations } from "./operations";
import type { NativeAction } from "./presentation";
import { knowledgePath } from "./view";

/** Lists platform audit events without implying that native edits are copied into a second audit source. */
export function KnowledgeHistory({ api, resourceId, configured, onNative, nativeDisabled }: {
  api: BrowserApi; resourceId: string; configured: boolean; onNative: NativeAction; nativeDisabled: boolean;
}) {
  const events = useQuery({ queryKey: [knowledgePath, resourceId, "events"], staleTime: 0,
    queryFn: () => api<SystemPublicationEvent[]>(`${knowledgePath}/${resourceId}/events`) });
  const names: Record<string, string> = { create: "建立知识库关联", saveDraft: "更新基础资料", sourceUpdate: "发起上游修改或恢复核实", organizations: "调整使用授权",
    enabled: "调整平台访问", delete: "解除关联", publish: "更新平台接入", withdraw: "撤回平台接入", restore: "恢复平台接入" };
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <KnowledgeOperations api={api} resourceId={resourceId} configured={configured} onNative={onNative} nativeDisabled={nativeDisabled}/>
    <Typography.Title level={5}>平台管理记录</Typography.Title>
    <Typography.Paragraph type="secondary">记录通过 Mothership 发起的平台操作；WeKnora 中的直接修改请在原生后台查看。</Typography.Paragraph>
    {events.isPending ? <Spin/> : events.error ? <Alert type="error" showIcon title={events.error.message}
      action={<Button onClick={() => void events.refetch()}>重试</Button>}/> : !events.data?.length ? <Empty description="暂无操作记录"/>
      : events.data.map(event => <div key={event.id} className="knowledge-history-entry">
        <TableDateTime value={event.at}/><div>
          <strong>{event.operation === "enabled" && event.details?.enabled !== undefined ? event.details.enabled ? "启用平台访问" : "停用平台访问" : names[event.operation] ?? event.operation}</strong>
          <div className="ms-cell-note">{event.details?.actorEmail ?? `用户 ID：${event.userId}`}</div>
          {event.details && "organizationIds" in event.details && <div>调整后授权：<OrganizationScope api={api} organizationIds={event.details.organizationIds ?? null} userIds={event.details.userIds} expanded/></div>}
        </div>
      </div>)}
  </Space>;
}
