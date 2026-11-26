import { useState } from "react";
import { Alert, Button, Descriptions, Drawer, Modal, Space } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@mothership/ui";
import { dateText, leaseText, modeText, type Api, type Pool, type RuntimeNode, type Instance } from "./types";
import { Capacity, InstanceTable, NodeTable, PoolTable, type RuntimeAction } from "./runtime-tables";
import { NodeForm, PoolForm } from "./runtime-forms";

type Confirm = { item: Pool | RuntimeNode; action: "toggle" | "delete" };
type Editor = { kind: "pool"; pool?: Pool } | { kind: "node"; pool: Pool; node?: RuntimeNode };

/** Platform-wide navigation from pools to nodes to native instance inventory. */
export function RuntimePage({ api }: { api: Api }) {
  const client = useQueryClient();
  const [poolId, setPool] = useState<string>();
  const [nodeId, setNode] = useState<string>();
  const [editor, edit] = useState<Editor>();
  const [confirm, ask] = useState<Confirm>();
  const [detail, setDetail] = useState<Instance>();
  const [notice, setNotice] = useState<string>();
  const pools = useQuery({ queryKey: ["runtime","pools"], queryFn: () => api<Pool[]>("/api/runtime/pools"), refetchInterval: 15000 });
  const nodes = useQuery({ queryKey: ["runtime","nodes",poolId], enabled: !!poolId, queryFn: () => api<RuntimeNode[]>("/api/runtime/pools/" + encodeURIComponent(poolId!) + "/nodes"), refetchInterval: 15000 });
  const instances = useQuery({ queryKey: ["runtime","instances",nodeId], enabled: !!nodeId, queryFn: () => api<Instance[]>("/api/runtime/nodes/" + encodeURIComponent(nodeId!) + "/instances"), refetchInterval: 10000 });
  const pool = pools.data?.find(p => p.id === poolId);
  const node = nodes.data?.find(n => n.id === nodeId);
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ["runtime"] }), client.invalidateQueries({ queryKey: ["workspace-options"] })]);
  const mutation = useMutation({ mutationFn: ({ item, action }: { item: Pool | RuntimeNode; action: "toggle" | "delete" | "check" }) => {
    const path = "/api/runtime/" + ("poolId" in item ? "nodes/" : "pools/") + encodeURIComponent(item.id);
    return action === "check" ? api<RuntimeNode>(path + "/check","POST") : api<Pool | RuntimeNode | null>(path,action === "delete" ? "DELETE" : "PATCH",action === "toggle" ? { active: !item.active } : undefined);
  }, onSuccess: async (r, v) => {
    ask(undefined); setNotice(v.action === "check" && r && "healthy" in r ? r.name + (r.healthy ? " · 连接正常" : " · 连接异常") : undefined); await refresh();
  } });
  function openPool(id?: string) { setPool(id); setNode(undefined); setNotice(undefined); mutation.reset(); }
  function act(item: Pool | RuntimeNode, action: RuntimeAction) {
    mutation.reset(); setNotice(undefined);
    if (action === "edit") { if ("poolId" in item && pool) edit({ kind: "node", pool, node: item }); else if (!("poolId" in item)) edit({ kind: "pool", pool: item }); }
    else if (action === "check") mutation.mutate({ item, action });
    else ask({ item, action });
  }
  const done = () => { edit(undefined); void refresh(); };
  const error = pools.error ?? nodes.error ?? instances.error ?? (!confirm && mutation.error);
  const firstPool = pools.data?.find(p => !p.protected && p.active);
  return <section className="ms-page">
    <PageHeader title={node?.name ?? pool?.name ?? "运行资源"} description={node ? "查看当前节点的运行实例与分配容量。" : pool ? modeText[pool.mode] + "。默认 " + leaseText(pool.defaultLeaseSeconds) + "，最长 " + leaseText(pool.maxLeaseSeconds) + "。" : "管理全平台的资源池、运行节点与实例分配。"}
      extra={node ? <Button onClick={() => setNode(undefined)}>返回节点</Button> : pool ? !pool.protected && pool.active && <Button type="primary" onClick={() => edit({ kind:"node", pool })}>接入节点</Button> :
        <Space wrap>{firstPool && <Button onClick={() => edit({ kind:"node", pool:firstPool })}>接入节点</Button>}<Button type="primary" onClick={() => edit({ kind:"pool" })}>新建资源池</Button></Space>}/>
    {poolId && <Space wrap aria-label="运行资源导航"><Button type="link" onClick={() => openPool()}>资源池</Button> / {nodeId ? <><Button type="link" onClick={() => setNode(undefined)}>{pool?.name ?? poolId}</Button> / {node?.name ?? nodeId}</> : pool?.name ?? poolId}</Space>}
    {error && <Alert type="error" title={error.message}/>}
    {notice && <Alert type="info" title={notice} closable/>}
    {nodeId ? <>{node && <Alert type="info" title={modeText[node.mode]} description={<Capacity item={node}/>}/>}
      <InstanceTable data={instances.data} loading={instances.isPending} onView={setDetail}/></> :
      poolId && pool ? <>{pool.protected && <Alert type="info" title="系统内置资源池及默认节点只读。扩容请新建资源池并接入节点。"/>}
        <NodeTable pool={pool} data={nodes.data} loading={nodes.isPending} onView={n => setNode(n.id)} onAction={act} busy={mutation.isPending}/></> :
        <PoolTable data={pools.data} loading={pools.isPending} onView={p => openPool(p.id)} onAction={act} busy={mutation.isPending}/>}
    {editor?.kind === "pool" && <PoolForm api={api} pool={editor.pool} onClose={() => edit(undefined)} onSaved={done}/>}
    {editor?.kind === "node" && <NodeForm api={api} pools={pools.data ?? []} initialPool={editor.pool} node={editor.node} onClose={() => edit(undefined)} onSaved={done}/>}
    {confirm && <Modal open title={confirm.action === "delete" ? "移除运行资源" : confirm.item.active ? "停用调度" : "启用调度"} okText="确认" okButtonProps={{ danger: confirm.action === "delete" }}
      onOk={() => mutation.mutate(confirm)} confirmLoading={mutation.isPending} onCancel={() => { if (!mutation.isPending) { ask(undefined); mutation.reset(); } }}>
      <p>{confirm.item.name} · {confirm.action === "delete" ? "仅可移除没有节点、工作台数据或实例引用的资源。" : confirm.item.active ? "停止接受新分配，已有工作台继续运行。" : "恢复接受新分配。"}</p>
      {mutation.error && <Alert type="error" title={mutation.error.message}/>}</Modal>}
    {detail && <Drawer open title="实例详情" size="min(450px,100vw)" onClose={() => setDetail(undefined)}><Descriptions column={1} size="small" items={Object.entries({
      实例标识: detail.id, 状态: detail.state ?? "未知", 资源池: pool?.name, 节点: node?.name, 到期时间: dateText(detail.expiresAt),
      工作台: detail.workspaceId ?? "未关联工作台", ...(detail.instanceId ? { Cluster分配标识: detail.instanceId, 原生实例: detail.providerId ?? "待确认" } : {}),
      ...(detail.workspaceId ? { 组织: detail.organizationId, 成员: detail.member?.name ?? detail.memberId, 邮箱: detail.member?.email } : {}),
      CPU: (detail.resources?.cpu ?? "未知") + " 核", 内存: (detail.resources?.memoryMb ?? "未知") + " MiB", 存储预留: (detail.resources?.diskGb ?? "未知") + " GiB",
    }).map(([label,children]) => ({ key:label,label,children }))}/></Drawer>}
  </section>;
}
