import { WorkDrawer, usePermissions } from "@mothership/ui";
import { Alert, Button, Descriptions, Input, Modal, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { TableDateTime } from "@mothership/ui";
import { InvitationOrganization, InvitationTypeTag } from "./invitation-content";
import type { IdentityApi, InvitationPreset, PlatformInvitation } from "./user-management-types";

type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";
const statuses: Record<InvitationStatus, { label: string; color: "warning" | "success" | "default" }> = {
  pending: { label: "待接受", color: "warning" },
  accepted: { label: "已接受", color: "success" },
  revoked: { label: "已撤回", color: "default" },
  expired: { label: "已过期", color: "default" },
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
      <Input aria-label="搜索受邀邮箱" placeholder="搜索受邀邮箱" allowClear value={search} style={{ width: 280, maxWidth: "100%" }}
        onChange={(event) => { setSearch(event.target.value); setPage(1); }}/>
      <Select aria-label="筛选邀请状态" value={statusFilter} style={{ width: 160, maxWidth: "100%" }}
        onChange={(value) => { setStatusFilter(value); setPage(1); }} options={[
          { value: "all", label: "全部邀请状态" },
          ...Object.entries(statuses).map(([value, status]) => ({ value, label: status.label })),
        ]}/>
    </div>
    <Table<PlatformInvitation> rowKey="id" loading={loading} dataSource={filtered} scroll={{ x: 1280 }}
      locale={{ emptyText: "没有符合条件的邀请记录" }}
      pagination={{ current: currentPage, pageSize: 10, onChange: setPage, showSizeChanger: false, showTotal: (total) => `共 ${total} 条邀请` }}
      columns={[
        { title: "受邀邮箱", dataIndex: "email", width: 230, render: (email: string) => <Typography.Text style={{ overflowWrap: "anywhere" }}>{email}</Typography.Text> },
        { title: "邀请类型", width: 130, render: (_, record) => <InvitationTypeTag invitation={record}/> },
        { title: "目标组织", width: 220, render: (_, record) => <InvitationOrganization invitation={record}/> },
        { title: "组织内角色", width: 120, render: (_, record) => record.organizationId
          ? record.roleName ?? record.role ?? "未知" : "—" },
        { title: "状态", width: 100, render: (_, record) => renderStatus(record) },
        { title: "有效期至", dataIndex: "expiresAt", width: 170, render: (value: string) => <TableDateTime value={value}/> },
        { title: "邀请人", width: 130, render: (_, record) => record.inviter?.name ?? "未知" },
        { title: "操作", fixed: "right", width: 144, render: (_, record) => {
          const status = invitationStatus(record, now);
          return <Space size={8} wrap>
            <Button type="link" disabled={revoke.isPending} aria-label={`查看发给${record.email}的邀请详情`} onClick={() => setDetailId(record.id)}>查看</Button>
            {permissions["invitation.revoke"] === "all" && status === "pending" && <Button type="link" danger disabled={revoke.isPending}
              aria-label={`撤回发给${record.email}的邀请`} onClick={() => { setNow(Date.now()); revoke.reset(); setRevokeId(record.id); }}>撤回</Button>}
            {permissions["invitation.create"] === "all" && (status === "expired" || status === "revoked") && <Button type="link" disabled={revoke.isPending}
              aria-label={`重新邀请${record.email}`} onClick={() => onInvite({
                email: record.email,
                ...(record.organizationId ? { organizationId: record.organizationId, ...(record.role ? { role: record.role } : {}) } : {}),
              })}>重新邀请</Button>}
          </Space>;
        } },
      ]}/>
    {detail && <WorkDrawer open title="邀请详情" onClose={() => setDetailId(undefined)} footer={<Button onClick={() => setDetailId(undefined)}>关闭</Button>}>
      <Descriptions column={1} size="small" items={[
        { key: "id", label: "邀请 ID", children: <Typography.Text copyable style={{ overflowWrap: "anywhere" }}>{detail.id}</Typography.Text> },
        { key: "email", label: "受邀邮箱", children: <Typography.Text style={{ overflowWrap: "anywhere" }}>{detail.email}</Typography.Text> },
        { key: "purpose", label: "邀请类型", children: <InvitationTypeTag invitation={detail}/> },
        { key: "organization", label: "目标组织", children: <InvitationOrganization invitation={detail}/> },
        ...(detail.organizationId ? [
          { key: "role", label: "组织内角色", children: detail.roleName ?? detail.role ?? "未知" },
        ] : []),
        { key: "status", label: "状态", children: renderStatus(detail) },
        { key: "created", label: "创建时间", children: new Date(detail.createdAt).toLocaleString("zh-CN") },
        { key: "expires", label: "有效期至", children: new Date(detail.expiresAt).toLocaleString("zh-CN") },
        { key: "accepted", label: "接受时间", children: detail.usedAt ? new Date(detail.usedAt).toLocaleString("zh-CN") : "—" },
        { key: "revoked", label: "撤回时间", children: detail.revokedAt ? new Date(detail.revokedAt).toLocaleString("zh-CN") : "—" },
        { key: "inviter", label: "邀请人", children: detail.inviter?.name ?? "未知" },
      ]}/>
      <Typography.Paragraph type="secondary" style={{ marginTop: 20 }}>邀请链接仅在生成时提供。
        {invitationStatus(detail, now) === "pending" ? "如未保存链接，可撤回此邀请后重新生成。" : "邀请记录中不保存原始链接。"}
      </Typography.Paragraph>
    </WorkDrawer>}
    {revoking && <Modal open title="撤回邀请" okText="确认撤回" cancelText="取消"
      onCancel={() => { if (!revoke.isPending) setRevokeId(undefined); }}
      onOk={() => {
        const currentTime = Date.now();
        setNow(currentTime);
        if (!revoke.isPending && invitationStatus(revoking, currentTime) === "pending") revoke.mutate(revoking.id);
      }}
      confirmLoading={revoke.isPending} closable={!revoke.isPending} keyboard={!revoke.isPending} mask={{ closable: !revoke.isPending }}
      cancelButtonProps={{ disabled: revoke.isPending }} okButtonProps={{ danger: true, disabled: invitationStatus(revoking, now) !== "pending" }}>
      <Typography.Paragraph style={{ overflowWrap: "anywhere" }}>确认撤回发给 {revoking.email} 的邀请？</Typography.Paragraph>
      <Typography.Paragraph type="secondary">撤回后链接立即失效，已注册账号和组织成员关系不受影响。</Typography.Paragraph>
      {invitationStatus(revoking, now) !== "pending" && <Alert type="warning" title="该邀请已不再处于待接受状态。"/>}
      {revoke.error && <Alert type="error" role="alert" showIcon title="撤回未成功" description={revoke.error.message}/>}
    </Modal>}
  </Space>;
}
