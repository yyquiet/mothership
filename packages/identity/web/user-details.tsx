import { WorkDrawer } from "@mothership/ui";
import { Alert, Avatar, Button, Descriptions, Empty, Space, Table, Tag, Typography } from "antd";
import type { PlatformUser } from "./user-management-types";

/** Displays an account's profile and memberships without changing organization administration. */
export function UserDetailsDrawer({ user, onClose, onInvite, open = true }: {
  user: PlatformUser;
  open?: boolean;
  onClose: () => void;
  onInvite: (email: string) => void;
}) {
  return <WorkDrawer footer={null} open={open} title="用户详情" size={620} onClose={onClose}>
    <Space orientation="vertical" size={24} className="identity-user-details">
      <Space size={14}>
        <Avatar size={52}>{user.name.slice(-1)}</Avatar>
        <div><Typography.Title level={4}>{user.name}</Typography.Title><Typography.Text type="secondary">{user.email}</Typography.Text></div>
      </Space>
      <Descriptions column={1} size="small" items={[
        { key: "id", label: "用户 ID", children: <Typography.Text copyable>{user.id}</Typography.Text> },
        { key: "role", label: "系统角色", children: user.platformAdmin ? "系统管理员" : "普通用户" },
        { key: "created", label: "注册时间", children: new Date(user.createdAt).toLocaleString("zh-CN") },
        { key: "updated", label: "最近更新", children: new Date(user.updatedAt).toLocaleString("zh-CN") },
      ]}/>
      <div>
        <div className="identity-membership-heading"><Typography.Title level={5}>所属组织（{user.organizations.length}）</Typography.Title>
          <Button type="link" onClick={() => onInvite(user.email)}>邀请加入组织</Button></div>
        {user.organizations.length ? <Table rowKey="memberId" size="small" pagination={false} scroll={{ x: 420 }} dataSource={user.organizations} columns={[
          { title: "组织", dataIndex: "name", render: (name: string, organization) => <Space orientation="vertical" size={2}>
            <span>{name}</span>{!organization.active && <Tag>组织已停用</Tag>}
          </Space> },
          { title: "组织内角色", dataIndex: "role", render: (role: string) => role === "admin" ? "组织管理员" : "成员" },
          { title: "成员状态", dataIndex: "memberActive", render: (active: boolean) => <Tag color={active ? "success" : "warning"}>{active ? "启用" : "停用"}</Tag> },
        ]}/> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未加入任何组织"/>}
      </div>
      {user.platformAdmin && <Alert type="info" title="系统管理员可管理全部组织，此处仅列出实际的成员关系。"/>}
      <Typography.Paragraph type="secondary">组织角色和成员启用状态在各组织的「成员管理」中维护。</Typography.Paragraph>
    </Space>
  </WorkDrawer>;
}
