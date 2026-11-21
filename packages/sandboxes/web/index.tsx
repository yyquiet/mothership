import { Alert, Button, Form, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
type Api = <T>(path: string, method?: string, value?: unknown) => Promise<T>;
type Workspace = { id: string; memberId: string; image: string; state: string; expiresAt: string | null; persistent: boolean };
type Member = { id: string; name: string; email: string; active: boolean };
const labels: Record<string, string> = {
  assigned: "已分配", starting: "启动中", ready: "运行中", stopping: "停止中", stopped: "已停止", failed: "失败", expired: "已到期",
};

/** Lists member assignments and lets administrators manage the workspace lifecycle. */
export function SandboxesPage({ api, organizationId }: { api: Api; organizationId: string }) {
  const base = `/api/organizations/${organizationId}`;
  const query = useQueryClient();
  const members = useQuery({ queryKey: ["members", organizationId], queryFn: () => api<Member[]>(base + "/members") });
  const items = useQuery({ queryKey: ["sandboxes", organizationId], queryFn: () => api<Workspace[]>(base + "/sandboxes") });
  const assign = useMutation({ mutationFn: (memberId: string) => api(base + "/sandboxes", "POST", { memberId }),
    onSuccess: () => query.invalidateQueries({ queryKey: ["sandboxes", organizationId] }) });
  const command = useMutation({ mutationFn: ({ id, action }: { id: string; action: "start" | "stop" }) =>
    api(`${base}/sandboxes/${id}/${action}`, "POST"),
    onSuccess: () => query.invalidateQueries({ queryKey: ["sandboxes", organizationId] }) });
  const names = new Map(members.data?.map((member) => [member.id, member.name]) ?? []);
  const assigned = new Set(items.data?.map((item) => item.memberId));
  const issue = members.error ?? items.error ?? assign.error ?? command.error;
  return <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
    <Typography.Title level={2}>成员沙盒</Typography.Title>
    <Form layout="inline" onFinish={({ memberId }) => assign.mutate(memberId)}>
      <Form.Item name="memberId" rules={[{ required: true }]}><Select placeholder="选择成员" style={{ width: 250 }}
        options={members.data?.filter((member) => member.active && !assigned.has(member.id)).map((member) => ({ value: member.id, label: member.name + " · " + member.email }))}/></Form.Item>
      <Button type="primary" htmlType="submit" loading={assign.isPending}>分配默认工作台</Button>
    </Form>
    {issue && <Alert type="error" title={issue.message}/>}
    <Table rowKey="id" loading={items.isPending} dataSource={items.data} columns={[
      { title: "成员", render: (_, row) => names.get(row.memberId) ?? row.memberId },
      { title: "状态", render: (_, row) => <Tag>{labels[row.state] ?? row.state}</Tag> },
      { title: "镜像", dataIndex: "image" },
      { title: "到期", render: (_, row) => row.expiresAt ? new Date(row.expiresAt).toLocaleString() : "—" },
      { title: "操作", render: (_, row) => <Space>
        <Button disabled={["ready", "stopping"].includes(row.state)} onClick={() => command.mutate({ id: row.id, action: "start" })}>
          {row.state === "starting" ? "查看进度" : "启动"}
        </Button>
        <Button disabled={!row.persistent || row.state !== "ready"} onClick={() => command.mutate({ id: row.id, action: "stop" })}>停止并保留数据</Button>
      </Space> },
    ]}/>
  </Space>;
}
