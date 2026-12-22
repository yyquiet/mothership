import { currentLanguage, translate, useT } from "@mothership/ui/i18n";
import { invitationConflict, RevocationFailure } from "./invitation-failure";
import { WorkDrawer, usePermissions } from "@mothership/ui";
import { Alert, Button, Descriptions, Input, Modal, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { TableDateTime } from "@mothership/ui";
import { InvitationOrganization, InvitationTypeTag } from "./invitation-content";
import { roleDisplayName, type IdentityApi, type InvitationPreset, type PlatformInvitation } from "./user-management-types";

type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";
const statuses: Record<InvitationStatus, { label: string; color: "warning" | "success" | "default" }> = {
  pending: { get label() { return translate("identity.pending"); }, color: "warning" },
  accepted: { get label() { return translate("identity.accepted"); }, color: "success" },
  revoked: { get label() { return translate("common.withdrawn"); }, color: "default" },
  expired: { get label() { return translate("identity.expired"); }, color: "default" },
};

/** Consumption and revocation remain final even after the original expiry time. */
function invitationStatus(invitation: PlatformInvitation, now: number): InvitationStatus {
  if (invitation.usedAt) return "accepted";
  if (invitation.revokedAt) return "revoked";
  return Date.parse(invitation.expiresAt) <= now ? "expired" : "pending";
}

/** Lists safe invitation history and exposes revocation without retaining original invitation tokens. */
export function PlatformInvitationsTable({ api, records, loading, onInvite }: {
  api: IdentityApi;
  records: PlatformInvitation[];
  loading: boolean;
  onInvite: (preset: InvitationPreset) => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<InvitationStatus | "all">("all");
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string>();
  const [revokeId, setRevokeId] = useState<string>();
  const [now, setNow] = useState(Date.now);
  const detail = records.find((record) => record.id === detailId);
  const revoking = records.find((record) => record.id === revokeId);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/invitations/${encodeURIComponent(id)}`, "DELETE"),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["platform-invitations"] });
      setRevokeId(undefined);
    },
    onError: () => { void client.invalidateQueries({ queryKey: ["platform-invitations"] }); },
  });
  const query = search.trim().toLowerCase();
  const filtered = [...records].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || left.id.localeCompare(right.id))
    .filter((record) => (!query || record.email.toLowerCase().includes(query)) &&
      (statusFilter === "all" || invitationStatus(record, now) === statusFilter));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / 10)));
  const renderStatus = (record: PlatformInvitation) => {
    const status = statuses[invitationStatus(record, now)];
    return <Tag color={status.color}>{status.label}</Tag>;
  };
  return <Space orientation="vertical" size={20} style={{ width: "100%" }}>
    <div className="ms-toolbar">
      <Input aria-label={t("identity.searchInvitedEmail")} placeholder={t("identity.searchInvitedEmail")} allowClear value={search} style={{ width: 280, maxWidth: "100%" }}
        onChange={(event) => { setSearch(event.target.value); setPage(1); }}/>
      <Select aria-label={t("identity.filterInvitationStatus")} value={statusFilter} style={{ width: 160, maxWidth: "100%" }}
        onChange={(value) => { setStatusFilter(value); setPage(1); }} options={[
          { value: "all", label: t("identity.allInvitationStatuses") },
          ...Object.entries(statuses).map(([value, status]) => ({ value, label: status.label })),
        ]}/>
    </div>
    <Table<PlatformInvitation> rowKey="id" loading={loading} dataSource={filtered} scroll={{ x: 1280 }}
      locale={{ emptyText: t("identity.noMatchingInvitations") }}
      pagination={{ current: currentPage, pageSize: 10, onChange: setPage, showSizeChanger: false, showTotal: (total) => t("identity.invitationCount", { count: total }) }}
      columns={[
        { title: t("identity.invitedEmail2"), dataIndex: "email", width: 230, render: (email: string) => <Typography.Text style={{ overflowWrap: "anywhere" }}>{email}</Typography.Text> },
        { title: t("identity.invitationType"), width: 130, render: (_, record) => <InvitationTypeTag invitation={record}/> },
        { title: t("identity.targetOrganization"), width: 220, render: (_, record) => <InvitationOrganization invitation={record}/> },
        { title: t("identity.organizationRole2"), width: 148, render: (_, record) => record.organizationId
          ? roleDisplayName(record.role, record.roleName) ?? t("common.unknown") : "—" },
        { title: t("common.status"), width: 100, render: (_, record) => renderStatus(record) },
        { title: t("identity.validUntil"), dataIndex: "expiresAt", width: 170, render: (value: string) => <TableDateTime value={value}/> },
        { title: t("identity.invitedBy"), width: 130, render: (_, record) => record.inviter?.name ?? t("common.unknown") },
        { title: t("common.actions"), fixed: "right", width: 144, render: (_, record) => {
          const status = invitationStatus(record, now);
          return <Space size={8} wrap>
            <Button type="link" disabled={revoke.isPending} aria-label={t("identity.viewInvitationTo", { email: record.email })} onClick={() => setDetailId(record.id)}>{t("common.view")}</Button>
            {permissions["invitation.revoke"] === "all" && status === "pending" && <Button type="link" danger disabled={revoke.isPending}
              aria-label={t("identity.revokeInvitationTo", { email: record.email })} onClick={() => { setNow(Date.now()); revoke.reset(); setRevokeId(record.id); }}>{t("common.withdraw")}</Button>}
            {permissions["invitation.create"] === "all" && (status === "expired" || status === "revoked") && <Button type="link" disabled={revoke.isPending}
              aria-label={t("identity.reinvite", { email: record.email })} onClick={() => onInvite({
                email: record.email,
                ...(record.organizationId ? { organizationId: record.organizationId, ...(record.role ? { role: record.role } : {}) } : {}),
              })}>{t("identity.reinvite2")}</Button>}
          </Space>;
        } },
      ]}/>
    {detail && <WorkDrawer open title={t("identity.invitationDetails")} onClose={() => setDetailId(undefined)} footer={<Button onClick={() => setDetailId(undefined)}>{t("common.close")}</Button>}>
      <Descriptions column={1} size="small" items={[
        { key: "id", label: t("identity.invitationId"), children: <Typography.Text copyable style={{ overflowWrap: "anywhere" }}>{detail.id}</Typography.Text> },
        { key: "email", label: t("identity.invitedEmail2"), children: <Typography.Text style={{ overflowWrap: "anywhere" }}>{detail.email}</Typography.Text> },
        { key: "purpose", label: t("identity.invitationType"), children: <InvitationTypeTag invitation={detail}/> },
        { key: "organization", label: t("identity.targetOrganization"), children: <InvitationOrganization invitation={detail}/> },
        ...(detail.organizationId ? [
          { key: "role", label: t("identity.organizationRole2"), children: roleDisplayName(detail.role, detail.roleName) ?? t("common.unknown") },
        ] : []),
        { key: "status", label: t("common.status"), children: renderStatus(detail) },
        { key: "created", label: t("identity.created"), children: new Date(detail.createdAt).toLocaleString(currentLanguage()) },
        { key: "expires", label: t("identity.validUntil"), children: new Date(detail.expiresAt).toLocaleString(currentLanguage()) },
        { key: "accepted", label: t("identity.acceptedOn"), children: detail.usedAt ? new Date(detail.usedAt).toLocaleString(currentLanguage()) : "—" },
        { key: "revoked", label: t("identity.revokedOn"), children: detail.revokedAt ? new Date(detail.revokedAt).toLocaleString(currentLanguage()) : "—" },
        { key: "inviter", label: t("identity.invitedBy"), children: detail.inviter?.name ?? t("common.unknown") },
      ]}/>
      <Typography.Paragraph type="secondary" style={{ marginTop: 20 }}>{t("identity.invitationLinksAreShownOnlyWhen")}
        {invitationStatus(detail, now) === "pending" ? t("identity.ifYouLostTheLinkRevoke") : t("identity.invitationHistoryDoesNotStoreLinks")}
      </Typography.Paragraph>
    </WorkDrawer>}
    {revoking && <Modal open title={t("identity.revokeInvitation")} okText={t("identity.confirmRevocation")} cancelText={t("common.cancel")}
      onCancel={() => { if (!revoke.isPending) setRevokeId(undefined); }}
      onOk={() => {
        const currentTime = Date.now();
        setNow(currentTime);
        if (!revoke.isPending && !invitationConflict(revoke.error) && invitationStatus(revoking, currentTime) === "pending") revoke.mutate(revoking.id);
      }}
      confirmLoading={revoke.isPending} closable={!revoke.isPending} keyboard={!revoke.isPending} mask={{ closable: !revoke.isPending }}
      cancelButtonProps={{ disabled: revoke.isPending }} okButtonProps={{ danger: true, disabled: !!invitationConflict(revoke.error) || invitationStatus(revoking, now) !== "pending" }}>
      <Typography.Paragraph style={{ overflowWrap: "anywhere" }}>{t("identity.revokePrompt", { email: revoking.email })}</Typography.Paragraph>
      <Typography.Paragraph type="secondary">{t("identity.revokeImpact")}</Typography.Paragraph>
      {!revoke.error && invitationStatus(revoking, now) !== "pending" && <Alert type="warning" title={t("identity.thisInvitationIsNoLongerPending")}/>}
      {revoke.error && <Alert type="error" role="alert" showIcon title={t("identity.revocationFailed")} description={<RevocationFailure error={revoke.error}/>}/>}
    </Modal>}
  </Space>;
}
