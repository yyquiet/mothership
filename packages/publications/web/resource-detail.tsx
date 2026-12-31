import { referenceLabel } from "./reference-label";
import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Empty, Space, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { FailureText, TableDateTime, WorkDrawer } from "@mothership/ui";
import type { OrganizationIds, ResourceReference, SystemPublicationEvent, SystemPublicationOperation } from "../contracts";
import type { ResourcePageProps } from "./index";
import { resourceScopeLabel } from "./organization-grant";

type Api = ResourcePageProps["api"];

/** Shows both access paths. Audit history also retains the exact user IDs. */
export function OrganizationScope({ api, organizationIds, userIds, expanded }: { api: Api; organizationIds: OrganizationIds; userIds?: string[]; expanded?: boolean }) {
  const t = useT();
  const organizations = useQuery({ queryKey: ["organizations"], enabled: !!organizationIds?.length,
    queryFn: () => api<{ id: string; name: string }[]>("/api/organizations") });
  const names = new Map(organizations.data?.map(({ id, name }) => [id, name]));
  const groups = organizationIds?.length ? organizationIds.map(id => names.get(id) ?? id).join(translate("common.listSeparator"))
    : organizationIds === null || !userIds?.length ? resourceScopeLabel(organizationIds) : "";
  return <span style={{ overflowWrap: "anywhere" }}>{groups}{!!userIds?.length && <>
    {groups && " · "}{expanded ? t("publications.userId") + userIds.join(translate("common.listSeparator")) : t("publications.selectedUsers2", { value: userIds.length })}
  </>}</span>;
}

/** Displays referenced releases and drafts with their organization scopes. */
export function ResourceReferenceList({ api, references }: { api: Api; references: ResourceReference[] }) {
  const t = useT();
  return references.length ? <div className="ms-resource-references">{references.map(reference =>
    <div key={referenceLabel(reference).key} className="ms-resource-reference">
      <strong>{referenceLabel(reference).label}</strong>
      <div><OrganizationScope api={api} organizationIds={reference.organizationIds} userIds={reference.userIds}/></div>
    </div>)}</div> : <Typography.Text type="secondary">{t("publications.noReferences")}</Typography.Text>;
}

/** Shared resource detail shell; domain pages supply their own actions and tabs. */
export function SystemResourceDrawer({ title, subtitle, status, actions, onClose, children, open = true, dirty = false }: {
  title: ReactNode; subtitle?: ReactNode; status?: ReactNode; actions?: ReactNode; onClose: () => void; children: ReactNode; open?: boolean; dirty?: boolean;
}) {
  const t = useT();
  return <WorkDrawer open={open} size={1080} title={t("common.resourceDetails")} onClose={onClose} className="ms-resource-drawer" footer={null} dirty={dirty}
    mask={{ closable: true }} closable={false} extra={close => <Button onClick={close}>{t("publications.backToList")}</Button>}>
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
  const t = useT();
  return <Descriptions size="small" column={1} items={[
    { key: "checks", label: t("publications.contentCheck"), children: checks },
    { key: "scope", label: t("publications.currentGrantsReadOnly"), children: <OrganizationScope api={api} organizationIds={organizationIds} userIds={userIds}/> },
    { key: "availability", label: t("publications.availability"), children: availability ?? (!enabled ? t("common.resourceStaysDisabledEnableAndGrant") : organizationIds?.length === 0 && !userIds?.length
      ? t("publications.noGrantsOrganizationsWillStillNeed") : t("publications.authorizedMembersAlsoNeedAccessTo")) },
    { key: "impact", label: t("publications.impact"), children: impact ?? t("publications.switchTheCurrentReleaseWhilePreserving") },
  ]}/>;
}

const operationNames: Record<SystemPublicationOperation, string> = {
  get forceInstall() { return translate("plugins.forceInstall"); },
  get create() { return translate("publications.createDraft"); }, get saveDraft() { return translate("common.saveDraft"); }, get copyDraft() { return translate("publications.copyPreviousVersionToDraft"); }, get publish() { return translate("common.release"); }, get organizations() { return translate("common.changeGrants"); },
  get enabled() { return translate("publications.changeActivation"); }, get withdraw() { return translate("common.withdrawVersion"); }, get restore() { return translate("common.restoreVersion"); }, get deleteDraft() { return translate("common.discardDraft"); }, get delete() { return translate("publications.deleteResource"); }, get sourceUpdate() { return translate("publications.requestUpstreamDocumentChange"); },
};

/** Loads bounded resource audit history without exposing configuration contents. */
export function ResourceHistory({ api, path, resourceId }: { api: Api; path: string; resourceId: string }) {
  const t = useT();
  const events = useQuery({ queryKey: [path, resourceId, "history"], staleTime: 0,
    queryFn: () => api<SystemPublicationEvent[]>(`${path}/${resourceId}/history`) });
  if (events.isPending) return <Spin/>;
  if (events.error) return <Alert type="error" showIcon title={<FailureText failure={events.error}/>}/>;
  if (!events.data?.length) return <Empty description={t("common.noActivityYet")}/>;
  return <Space orientation="vertical" size={12} className="ms-full-width">{events.data.map((event) =>
    <div key={event.id} className="ms-resource-history-entry"><TableDateTime value={event.at}/>
      <div>{event.operation === "forceInstall" && event.details?.forceInstall !== undefined
        ? event.details.forceInstall ? t("plugins.forceInstallOn") : t("plugins.forceInstallOff")
        : event.operation === "enabled" && event.details?.enabled !== undefined
        ? event.details.enabled ? t("common.enableResource") : t("common.disableResource") : operationNames[event.operation]}
        {event.details?.versionNumber !== undefined ? ` · v${event.details.versionNumber}` : event.versionId ? t("publications.version", { versionId: event.versionId }) : ""}
        {event.details?.draftRevision !== undefined && t("publications.draftR", { draftRevision: event.details.draftRevision })}
        {event.details && "organizationIds" in event.details && <div className="ms-cell-note">{t("common.updatedAccess")}<OrganizationScope api={api} organizationIds={event.details.organizationIds ?? null} userIds={event.details.userIds} expanded/></div>}
        <span className="ms-cell-note">{event.details?.actorEmail ?? t("common.userId", { userId: event.userId })}</span>
        {!event.details && <span className="ms-cell-note">{t("publications.actionDetailsUnavailableForThisHistorical")}</span>}
      </div>
    </div>)}</Space>;
}
