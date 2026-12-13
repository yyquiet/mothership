import { WorkDrawer, usePermissions } from "@mothership/ui";
import { Alert, Avatar, Button, Descriptions, Empty, Space, Table, Tag, Typography } from "antd";
import type { IdentityApi, PlatformUser } from "./user-management-types";
import { EnterpriseGroups } from "./enterprise-directories";

/** Displays an account's profile and memberships without changing organization administration. */
export function UserDetailsDrawer({ api, user, onClose, onInvite, onStatusChange, open = true }: {
  api: IdentityApi;
  user: PlatformUser;
  open?: boolean;
  onClose: () => void;
  onInvite: (email: string) => void;
  onStatusChange: () => void;
}) {
  const permissions = usePermissions();
  return <WorkDrawer footer={null} open={open} title="用户详情" size={620} onClose={onClose}>
    <Space orientation="vertical" size={24} className="identity-user-details">
      <Space size={14}>
        <Avatar size={52}>{user.name.slice(-1)}</Avatar>
        <div><Typography.Title level={4}>{user.name}</Typography.Title><Typography.Text type="secondary">{user.email}</Typography.Text></div>
      </Space>
      <Descriptions column={1} size="small" items={[
        { key: "id", label: "用户 ID", children: <Typography.Text copyable>{user.id}</Typography.Text> },
        { key: "role", label: "系统角色", children: user.roleName ?? "普通用户" },
        { key: "status", label: "账号状态", children: <Space size={8} wrap>
          <Tag color={user.active ? "success" : "warning"}>{user.active ? "启用" : "停用"}</Tag>
          {permissions["user.update"] && <Button type="link" danger={user.active} disabled={user.active && !user.canSuspend} onClick={onStatusChange}>{user.active ? "停用用户" : "恢复用户"}</Button>}
        </Space> },
        { key: "created", label: "注册时间", children: new Date(user.createdAt).toLocaleString("zh-CN") },
        { key: "updated", label: "最近更新", children: new Date(user.updatedAt).toLocaleString("zh-CN") },
      ]}/>
      <div>
        <div className="identity-membership-heading"><Typography.Title level={5}>所属组织（{user.organizations.length}）</Typography.Title>
          {permissions["invitation.create"] === "all" && <Button type="link" disabled={!user.active} onClick={() => onInvite(user.email)}>邀请加入组织</Button>}</div>
        {user.organizations.length ? <Table rowKey="memberId" size="small" pagination={false} scroll={{ x: 420 }} dataSource={user.organizations} columns={[
          { title: "组织", dataIndex: "name", render: (name: string, organization) => <Space orientation="vertical" size={2}>
            <span>{name}</span>{!organization.active && <Tag>组织已停用</Tag>}
          </Space> },
          { title: "组织内角色", dataIndex: "roleName" },
          { title: "成员状态", dataIndex: "memberActive", render: (active: boolean) => <Tag color={active ? "success" : "warning"}>{active ? "启用" : "停用"}</Tag> },
        ]}/> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未加入任何组织"/>}
      </div>
      {permissions["user.read"] && <EnterpriseGroups api={api} userId={user.id}/>}
      {!user.active && <Alert type="warning" title="账号已停用，全部组织的访问已暂停。组织成员与模型预算仍保留各自状态。"/>}
      {permissions["user.update"] && user.active && !user.canSuspend && <Typography.Text type="secondary">不能停用当前登录账号。</Typography.Text>}
      <Typography.Paragraph type="secondary">组织角色和成员启用状态在各组织的「成员管理」中维护。</Typography.Paragraph>
    </Space>
  </WorkDrawer>;
}
