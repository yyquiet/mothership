import { useState } from "react";
import { Alert, Button, Drawer, Form, Popconfirm, Select, Space, Table, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@mothership/ui";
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
  const [details, setDetails] = useState<string>();
  const members = useQuery({ queryKey: ["members", organizationId], queryFn: () => api<Member[]>(base + "/members") });
  const items = useQuery({ queryKey: ["sandboxes", organizationId], queryFn: () => api<Workspace[]>(base + "/sandboxes"), refetchInterval: 10_000 });
  const assign = useMutation({ mutationFn: (memberId: string) => api(base + "/sandboxes", "POST", { memberId }),
    onSuccess: () => query.invalidateQueries({ queryKey: ["sandboxes", organizationId] }) });
  const diagnosticPath = `${base}/sandboxes/${details}/diagnostic`;
  const diagnostic = useQuery({ queryKey: [diagnosticPath], enabled: !!details,
    queryFn: () => api<{ workspace: Workspace; dsh: string; sync: string }>(diagnosticPath) });
  const command = useMutation({ mutationFn: ({ id, action }: { id: string; action: "start" | "stop" | "restart" }) =>
    api(`${base}/sandboxes/${id}/${action}`, "POST"),
    onSuccess: async () => {
      await query.invalidateQueries({ queryKey: ["sandboxes", organizationId] });
      if (details) await diagnostic.refetch();
    } });
  const names = new Map(members.data?.map((member) => [member.id, member.name]) ?? []);
  const assigned = new Set(items.data?.map((item) => item.memberId));
  const issue = members.error ?? items.error ?? assign.error ?? command.error;
  return <section className="ms-page">
    <PageHeader title="成员沙盒" description="分配独立工作台，查看运行状态与企业资源的同步情况。"/>
    <Form className="ms-toolbar" layout="inline" onFinish={({ memberId }) => assign.mutate(memberId)}>
      <Form.Item name="memberId" rules={[{ required: true }]}><Select placeholder="选择成员" style={{ width: 250 }}
        options={members.data?.filter((member) => member.active && !assigned.has(member.id)).map((member) => ({ value: member.id, label: member.name + " · " + member.email }))}/></Form.Item>
      <Button type="primary" htmlType="submit" loading={assign.isPending}>分配默认工作台</Button>
    </Form>
    {issue && <Alert type="error" title={issue.message}/>}
    <Table rowKey="id" scroll={{ x: 1100 }} loading={items.isPending} dataSource={items.data} columns={[
      { title: "成员", render: (_, row) => names.get(row.memberId) ?? row.memberId },
      { title: "状态", render: (_, row) => <Tag color={row.state === "ready" ? "success" : row.state === "failed" ? "error" : ["starting", "stopping"].includes(row.state) ? "processing" : "default"}>{labels[row.state] ?? row.state}</Tag> },
      { title: "镜像", dataIndex: "image" },
      { title: "到期", render: (_, row) => row.expiresAt ? new Date(row.expiresAt).toLocaleString() : "—" },
      { title: "操作", fixed: "right", width: 144, render: (_, row) => <Space size={8} wrap>
        <Button type="link" disabled={["ready", "stopping"].includes(row.state)} onClick={() => command.mutate({ id: row.id, action: "start" })}>
          {row.state === "starting" ? "查看进度" : "启动"}
        </Button>
        <Button type="link" disabled={!row.persistent || row.state !== "ready"} onClick={() => command.mutate({ id: row.id, action: "stop" })}>停止并保留数据</Button>
        <Button type="link" onClick={() => setDetails(row.id)}>诊断</Button>
      </Space> },
    ]}/>
    <Drawer title="工作台诊断" open={!!details} onClose={() => setDetails(undefined)} extra={<Button onClick={() => void diagnostic.refetch()}>刷新</Button>}>
      {diagnostic.error && <Alert type="error" title={diagnostic.error.message}/>}
      {diagnostic.data && <Space orientation="vertical">
        <div>诊断编号：{diagnostic.data.workspace.id}</div>
        <div>Cluster：{labels[diagnostic.data.workspace.state]}</div>
        <div>DSH：{{ ready: "可访问", failed: "启动失败", starting: "启动中", unavailable: "不可访问" }[diagnostic.data.dsh]}</div>
        <div>企业资源：{{ current: "已同步", pending: "待同步", disabled: "未配置", unknown: "未知" }[diagnostic.data.sync]}</div>
        <Popconfirm title="重启会中断正在运行的任务" onConfirm={() => details && command.mutate({ id: details, action: "restart" })}>
          <Button disabled={diagnostic.data.workspace.state !== "ready"} loading={command.isPending}>重启 DSH 并同步配置</Button>
        </Popconfirm>
      </Space>}
    </Drawer>
  </section>;
}
