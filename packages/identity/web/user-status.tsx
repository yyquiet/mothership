import { Alert, Modal, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { IdentityApi, PlatformUser } from "./user-management-types";

/** Confirms account-wide access changes while preserving independent organization and budget settings. */
export function UserStatusModal({ user, api, onClose }: { user: PlatformUser; api: IdentityApi; onClose: () => void }) {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => api(`/api/users/${user.id}`, "PATCH", { active: !user.active }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["users"] }); onClose(); },
  });
  return <Modal open title={user.active ? "停用用户" : "恢复用户"} okText={user.active ? "确认停用" : "确认恢复"}
    okButtonProps={{ danger: user.active }} confirmLoading={mutation.isPending} cancelText="取消"
    onOk={() => { if (!mutation.isPending) mutation.mutate(); }}
    onCancel={() => { if (!mutation.isPending) onClose(); }} closable={!mutation.isPending} keyboard={!mutation.isPending}
    mask={{ closable: !mutation.isPending }} cancelButtonProps={{ disabled: mutation.isPending }}>
    <Typography.Paragraph><strong>{user.name}</strong> · {user.email}</Typography.Paragraph>
    <Typography.Paragraph>{user.active
      ? "停用后立即撤销所有登录会话，拒绝登录和全部组织的运行时访问，并请求停止所有工作台。工作台数据、组织成员状态和模型预算保留。"
      : "恢复后需要重新登录。原先停用的组织、成员及暂停的模型预算继续保留原状态；工作台需手动启动。"}</Typography.Paragraph>
    {user.active && user.platformAdmin && <Alert type="warning" showIcon title="该用户是系统管理员，停用后将同时失去平台管理访问。"/>}
    {mutation.error && <Alert type="error" showIcon title="操作未成功" description={mutation.error.message}/>}
  </Modal>;
}
