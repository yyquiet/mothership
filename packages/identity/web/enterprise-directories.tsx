import { WorkDrawer, usePermissions } from "@mothership/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Input, Modal, Space, Tag, Typography } from "antd";
import { useState } from "react";
import type { IdentityApi } from "./user-management-types";

const root = "/api/enterprise-directories";
const date = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN") : "—";
type Directory = { id: string; name: string; active: boolean; available: boolean; frozen: boolean; revision: number;
  generation: string; syncedAt: string | null; expiresAt: string | null; resources: string[] };
type Groups = Pick<Directory, "id" | "name" | "available" | "expiresAt"> & {
  items: { kind: "group" | "department"; name: string; externalId: string; organization: string; organizationId: string }[];
};
type Action = { source: Directory; operation: "snapshot" | "freeze" };

/** Reads the current membership projection only, independently for each active provider. */
export function EnterpriseGroups({ api, userId }: { api: IdentityApi; userId: string }) {
  const groups = useQuery({ queryKey: ["enterprise-directories", "user", userId], staleTime: 0, refetchInterval: 30000,
    queryFn: () => api<Groups[]>(`/api/users/${encodeURIComponent(userId)}/enterprise-groups`) });
  if (groups.error) return <Alert type="warning" title="无法读取企业目录" action={<Button onClick={() => void groups.refetch()}>重试</Button>}/>;
  if (!groups.data?.length) return null;
  return <Space orientation="vertical"><Typography.Title level={5}>企业部门与用户组</Typography.Title>
    {groups.data.map(source => <div key={source.id}>
      <Typography.Text strong>{source.name}</Typography.Text>
      {!source.available || !source.expiresAt || Date.parse(source.expiresAt) <= Date.now() ? <Tag color="warning">目录不可用</Tag>
        : source.items.length ? source.items.map(item =>
          <div key={JSON.stringify([item.organizationId, item.kind, item.externalId])}>{item.organization} · {item.kind === "group" ? "用户组" : "部门"} · {item.name}</div>)
        : <div>暂无所属部门或用户组</div>}
    </div>)}
  </Space>;
}

function DirectoryAction({ api, action: { source, operation }, onClose }: { api: IdentityApi; action: Action; onClose: () => void }) {
  const client = useQueryClient();
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const mutation = useMutation({
    mutationFn: async () => {
      const path = `${root}/${source.id}/${operation}`, generation = source.generation;
      if (operation === "freeze") return api(path, "POST", { generation });
      let snapshot: unknown;
      try { snapshot = JSON.parse(input); } catch { throw new Error("请输入有效的 JSON 快照"); }
      return api(path, "PUT", { generation, snapshot });
    },
    onSettled: async () => { await client.invalidateQueries({ queryKey: ["enterprise-directories"] }); },
    onSuccess: onClose,
  });
  const failure = mutation.error && <Alert showIcon type="error" title="操作失败" description={mutation.error.message}/>;
  if (operation === "freeze") return <Modal open title="立即冻结目录来源？" okText="确认冻结" cancelText="取消"
    okButtonProps={{ danger: true }} confirmLoading={mutation.isPending} cancelButtonProps={{ disabled: mutation.isPending }}
    onCancel={() => { if (!mutation.isPending) onClose(); }} onOk={() => { if (!mutation.isPending) mutation.mutate(); }}>
    <Typography.Paragraph>冻结「{source.name}」后，{source.resources.length} 个关联知识库将拒绝成员访问。导入更高修订的有效快照后，兼容的绑定才会恢复。</Typography.Paragraph>
    {failure}
  </Modal>;
  return <WorkDrawer open title={`导入企业目录 · ${source.name}`} size={760} onClose={onClose}
    dirty={!!input} submitting={mutation.isPending || reading} submitText="确认映射并导入" submitButtonProps={{ disabled: !input.trim() }}
    onSubmit={() => mutation.mutate()}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      <Alert showIcon type="warning" title={`请核对 ID 映射，完整快照将替换修订 ${source.revision}`}
        description="未列入的关系将立即失效。不会创建账号、加入组织或授予角色。同步失败会冻结来源，恢复时须提交更高修订的有效快照。"/>
      <label htmlFor="directory-file">选择 JSON 文件（最多 2 MiB），或直接粘贴完整快照</label>
      <input id="directory-file" type="file" accept=".json,application/json" disabled={reading || mutation.isPending}
        onChange={async event => {
          const file = event.target.files?.[0];
          if (!file) return;
          setError(""); setInput(""); setReading(true);
          try {
            if (file.size > 2 * 1024 * 1024) throw new Error();
            setInput(await file.text());
          } catch { setError("请检查文件大小和读取权限"); }
          finally { setReading(false); }
        }}/>
      {error && <Alert type="error" title={error}/>}
      <Input.TextArea aria-label="完整目录快照" rows={16} value={input} onChange={event => setInput(event.target.value)}
        placeholder='{"revision":1,"expiresAt":"…","users":[],"departments":[],"groups":[]}' disabled={reading || mutation.isPending}/>
      {failure}
    </Space>
  </WorkDrawer>;
}

/** Lists host-bound sources, dependent libraries and sync health, including disabled sources. */
export function EnterpriseDirectories({ api }: { api: IdentityApi }) {
  const permissions = usePermissions();
  const [action, setAction] = useState<Action>();
  const directories = useQuery({ queryKey: ["enterprise-directories"], enabled: !!permissions["extension.manage"],
    queryFn: () => api<Directory[]>(root), staleTime: 0, refetchInterval: 30000 });
  if (!permissions["extension.manage"]) return null;
  if (directories.error) return <Alert type="error" title="无法读取企业目录" description={directories.error.message}
    action={<Button onClick={() => void directories.refetch()}>重试</Button>}/>;
  if (!directories.data?.length) return null;
  return <Space orientation="vertical" className="ms-full-width" size={16}>
    <Typography.Title level={4}>企业目录</Typography.Title>
    {directories.data.map(source => <Card key={source.id} size="small">
      <Space orientation="vertical" size={12} className="ms-full-width">
        <Space wrap><strong>{source.name}</strong><Tag color={source.available ? "success" : "warning"}>
          {!source.active ? "已停用" : source.frozen ? "已冻结" : source.available ? "可用" : source.revision ? "快照已失效" : "等待导入"}</Tag>
          <Typography.Text type="secondary">修订 {source.revision}</Typography.Text></Space>
        <Space wrap><span>最近成功 {date(source.syncedAt)}</span><span>过期时间 {date(source.expiresAt)}</span></Space>
        {!!source.resources.length && <details><summary>关联知识库（{source.resources.length}）</summary>
          {source.resources.map(id => <div key={id}><Typography.Text copyable>{id}</Typography.Text></div>)}</details>}
        {source.active && <Space wrap>
          <Button onClick={() => setAction({ source, operation: "snapshot" })}>导入快照</Button>
          <Button danger disabled={source.frozen} onClick={() => setAction({ source, operation: "freeze" })}>立即冻结</Button>
        </Space>}
      </Space>
    </Card>)}
    {action && <DirectoryAction api={api} action={action} onClose={() => setAction(undefined)}/>}
  </Space>;
}
