import { useT } from "@mothership/ui/i18n";
import { Alert, Button, Empty, Space, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { OrganizationScope } from "@mothership/publications/web";
import { FailureText, TableDateTime, type BrowserApi } from "@mothership/ui";
import type { SystemPublicationEvent } from "@mothership/publications/contracts";
import { KnowledgeOperations } from "./operations";
import type { NativeAction } from "./presentation";
import { knowledgePath } from "./view";

/** Lists platform audit events without implying that native edits are copied into a second audit source. */
export function KnowledgeHistory({ api, resourceId, configured, onNative, nativeDisabled }: {
  api: BrowserApi; resourceId: string; configured: boolean; onNative: NativeAction; nativeDisabled: boolean;
}) {
  const t = useT();
  const events = useQuery({ queryKey: [knowledgePath, resourceId, "events"], staleTime: 0,
    queryFn: () => api<SystemPublicationEvent[]>(`${knowledgePath}/${resourceId}/events`) });
  const names: Record<string, string> = { create: t("knowledge.linkKnowledgeBase"), saveDraft: t("knowledge.updateBasicDetails"), sourceUpdate: t("knowledge.requestUpstreamChangeOrRecoveryCheck"), organizations: t("common.changeGrants"),
    enabled: t("knowledge.changePlatformAccess"), delete: t("knowledge.unlink"), publish: t("knowledge.updatePlatformIntegration"), withdraw: t("knowledge.withdrawPlatformIntegration"), restore: t("knowledge.restorePlatformIntegration") };
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <KnowledgeOperations api={api} resourceId={resourceId} configured={configured} onNative={onNative} nativeDisabled={nativeDisabled}/>
    <Typography.Title level={5}>{t("knowledge.platformActivity")}</Typography.Title>
    <Typography.Paragraph type="secondary">{t("knowledge.operationsStartedInMothershipCheckWeknora")}</Typography.Paragraph>
    {events.isPending ? <Spin/> : events.error ? <Alert type="error" showIcon title={<FailureText failure={events.error}/>}
      action={<Button onClick={() => void events.refetch()}>{t("common.retry")}</Button>}/> : !events.data?.length ? <Empty description={t("common.noActivityYet")}/>
      : events.data.map(event => <div key={event.id} className="knowledge-history-entry">
        <TableDateTime value={event.at}/><div>
          <strong>{event.operation === "enabled" && event.details?.enabled !== undefined ? event.details.enabled ? t("knowledge.enablePlatformAccess") : t("knowledge.disablePlatformAccess") : names[event.operation] ?? event.operation}</strong>
          <div className="ms-cell-note">{event.details?.actorEmail ?? t("common.userId", { userId: event.userId })}</div>
          {event.details && "organizationIds" in event.details && <div>{t("common.updatedAccess")}<OrganizationScope api={api} organizationIds={event.details.organizationIds ?? null} userIds={event.details.userIds} expanded/></div>}
        </div>
      </div>)}
  </Space>;
}
