import { useState } from "react";
import { Alert, Button, Descriptions, Input, Modal, Select, Space } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePermissions, PageHeader, WorkDrawer } from "@mothership/ui";
import { dateText, instanceStateText, leaseText, modeText, type Api, type Pool, type RuntimeNode, type Instance } from "./types";
import { Capacity, InstanceTable, NodeTable, PoolTable, type RuntimeAction } from "./runtime-tables";
import { NodeForm, PoolForm } from "./runtime-forms";
import { runtimePages, type RuntimePageKind } from "./runtime-config";

type Confirm = { item: Pool | RuntimeNode; action: "toggle" | "delete" };
type Editor = { kind: "pool"; pool?: Pool } | { kind: "node"; pool: Pool; node?: RuntimeNode };

/** Mounts an independent state and cache scope for each fixed management API. */
export function RuntimePage({ api, kind = "workspace" }: { api: Api; kind?: RuntimePageKind }) {
  return <RuntimeResources key={kind} api={api} kind={kind}/>;
}

/** Navigates from scoped pools to nodes and managed instances. */
function RuntimeResources({ api, kind }: { api: Api; kind: RuntimePageKind }) {
  const permissions = usePermissions();
  const view = runtimePages[kind], base = view.base;
  const client = useQueryClient();
  const [poolId, setPool] = useState<string>();
  const [nodeId, setNode] = useState<string>();
  const [editor, edit] = useState<Editor>();
  const [confirm, ask] = useState<Confirm>();
  const [detail, setDetail] = useState<Instance>();
  const [notice, setNotice] = useState<string>();
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string>();
  const pools = useQuery({ queryKey: [base,"pools"], queryFn: () => api<Pool[]>(base + "/pools"), refetchInterval: 15000 });
  const nodes = useQuery({ queryKey: [base,"nodes",poolId], enabled: !!permissions["node.read"] && !!poolId, queryFn: () => api<RuntimeNode[]>(base + "/pools/" + encodeURIComponent(poolId!) + "/nodes"), refetchInterval: 15000 });
  const instances = useQuery({ queryKey: [base,"instances",nodeId], enabled: !!permissions["node.read"] && !!nodeId, queryFn: () => api<Instance[]>(base + "/nodes/" + encodeURIComponent(nodeId!) + "/instances"), refetchInterval: 10000 });
  const pool = pools.data?.find(p => p.id === poolId);
  const node = nodes.data?.find(n => n.id === nodeId);
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: [base] }),
    ...(kind === "workspace" ? [client.invalidateQueries({ queryKey: ["workspace-options"] })] : [])]);
  const mutation = useMutation({ mutationFn: ({ item, action }: { item: Pool | RuntimeNode; action: "toggle" | "delete" | "check" }) => {
    const path = base + "/" + ("poolId" in item ? "nodes/" : "pools/") + encodeURIComponent(item.id);
    return action === "check" ? api<RuntimeNode>(path + "/check","POST") :
      api<Pool | RuntimeNode | null>(path,action === "delete" ? "DELETE" : "PATCH",action === "toggle" ? { active: !item.active } : undefined);
  }, onSuccess: async (result, variables) => {
    ask(undefined);
    setNotice(variables.action === "check" && result && "healthy" in result ? result.name + (result.healthy ? " · 连接正常" : " · 连接异常") : undefined);
    await refresh();
  } });
  function openPool(id?: string) { setPool(id); setNode(undefined); setNotice(undefined); mutation.reset(); }
  function act(item: Pool | RuntimeNode, action: RuntimeAction) {
    mutation.reset(); setNotice(undefined);
    if (action === "edit") {
      if ("poolId" in item && pool) edit({ kind:"node",pool,node:item });
      else if (!("poolId" in item)) edit({ kind:"pool",pool:item });
    } else if (action === "check") mutation.mutate({ item,action });
    else ask({ item,action });
  }
  const done = () => { edit(undefined); void refresh(); };
  const poolSaved = (saved: Pool) => {
    const created = editor?.kind === "pool" && !editor.pool;
    edit(undefined);
    void refresh().then(() => { if (created && permissions["node.read"]) openPool(saved.id); });
  };
  const error = pools.error ?? nodes.error ?? instances.error ?? (!confirm && mutation.error);
  const firstPool = pools.data?.find(p => p.active);
  const tags = [...new Set(pools.data?.flatMap(p => p.tags.filter(t => t !== view.tag)) ?? [])].sort();
  const filteredPools = pools.data?.filter(p => (!tagFilter || p.tags.includes(tagFilter)) &&
    [p.name,...p.tags].join(" ").toLowerCase().includes(search.toLowerCase()));
  return <section className="ms-page">
    <PageHeader title={node?.name ?? pool?.name ?? view.title}
      description={node ? "查看当前节点的实例与分配容量。" : pool ? modeText[pool.mode] + "。默认 " + leaseText(pool.defaultLeaseSeconds) + "，最长 " + leaseText(pool.maxLeaseSeconds) + "。" : view.description}
      extra={node ? <Button onClick={() => setNode(undefined)}>返回节点</Button> : pool ? pool.active && permissions["node.manage"] && <Button type="primary" onClick={() => edit({ kind:"node",pool })}>接入节点</Button> :
        <Space wrap>{firstPool && permissions["node.manage"] && <Button onClick={() => edit({ kind:"node",pool:firstPool })}>接入节点</Button>}{permissions["pool.manage"] && <Button type="primary" onClick={() => edit({ kind:"pool" })}>新建资源池</Button>}</Space>}/>
    {poolId && <Space wrap aria-label={view.title + "导航"}><Button type="link" onClick={() => openPool()}>{view.title}</Button> / {nodeId ?
      <><Button type="link" onClick={() => setNode(undefined)}>{pool?.name ?? poolId}</Button> / {node?.name ?? nodeId}</> : pool?.name ?? poolId}</Space>}
    {error && <Alert type="error" title={error.message}/>}
    {notice && <Alert type="info" title={notice} closable/>}
    {pool && !pool.active && <Alert type="warning" title="资源池已暂停新分配，已有实例继续运行。"/>}
    {nodeId ? <>{node && <Alert type="info" title={modeText[node.mode]} description={<Capacity item={node}/>}/>}
      <InstanceTable kind={kind} data={instances.data} loading={instances.isPending} onView={setDetail}/></> :
      poolId && pool ? <>{pool.protected && <Alert type="info" title="内置资源可修改配置及启停新分配，但不能删除。"/>}
        <NodeTable pool={pool} data={nodes.data} loading={nodes.isPending} onView={n => setNode(n.id)} onAction={act} busy={mutation.isPending}/></> :
        <><div className="ms-toolbar"><Input aria-label="搜索资源池" placeholder="搜索资源池名称、标签" allowClear value={search} onChange={e => setSearch(e.target.value)} style={{ width:260,maxWidth:"100%" }}/>
          <Select aria-label="筛选标签" placeholder="全部标签" allowClear value={tagFilter} onChange={setTagFilter} style={{ minWidth:160,maxWidth:"100%" }} options={tags.map(value => ({ value,label:value }))}/></div>
          <PoolTable data={filteredPools} loading={pools.isPending} onView={p => openPool(p.id)} onAction={act} busy={mutation.isPending}/></>}
    {editor?.kind === "pool" && <PoolForm api={api} kind={kind} pool={editor.pool} onClose={() => edit(undefined)} onSaved={poolSaved}/>}
    {editor?.kind === "node" && <NodeForm api={api} kind={kind} pools={pools.data ?? []} initialPool={editor.pool} node={editor.node} onClose={() => edit(undefined)} onSaved={done}/>}
    {confirm && <Modal open title={confirm.action === "delete" ? "移除资源" : confirm.item.active ? "暂停新分配" : "恢复新分配"} okText="确认" okButtonProps={{ danger:confirm.action === "delete" }}
      onOk={() => mutation.mutate(confirm)} confirmLoading={mutation.isPending} onCancel={() => { if (!mutation.isPending) { ask(undefined); mutation.reset(); } }}>
      <p>{confirm.item.name} · {confirm.action === "delete" ? "仅可移除没有节点、工作台数据或实例引用的普通资源。" :
        confirm.item.active ? "暂停接受新的实例分配，已有实例按原租期继续运行。" : "恢复接受新的实例分配。"}</p>
      {mutation.error && <Alert type="error" title={mutation.error.message}/>}
    </Modal>}
    {detail && <WorkDrawer footer={null} open title="实例详情" size="min(450px,100vw)" onClose={() => setDetail(undefined)}>
      <Descriptions column={1} size="small" items={Object.entries({
        实例标识:detail.id, 状态:instanceStateText(detail.state), 资源池:pool?.name, 节点:node?.name, 到期时间:dateText(detail.expiresAt),
        ...(kind === "workspace" ? { 工作台:detail.workspaceId ?? "未关联工作台" } : {}),
        ...(detail.instanceId ? { Cluster分配标识:detail.instanceId, 原生实例:detail.providerId ?? "待确认" } : {}),
        ...(detail.workspaceId ? { 组织:detail.organizationId, 成员:detail.member?.name ?? detail.memberId, 邮箱:detail.member?.email } : {}),
        CPU:(detail.resources?.cpu ?? "未知") + " 核", 内存:(detail.resources?.memoryMb ?? "未知") + " MiB", 存储预留:(detail.resources?.diskGb ?? "未知") + " GiB",
      }).map(([label,children]) => ({ key:label,label,children }))}/>
    </WorkDrawer>}
  </section>;
}
