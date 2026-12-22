import { useT } from "@mothership/ui/i18n";
import { useState } from "react";
import { Alert, Button, Descriptions, Input, Modal, Select, Space } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FailureText, usePermissions, PageHeader, WorkDrawer } from "@mothership/ui";
import { dateText, instanceStateText, leaseText, modeText, type Api, type Pool, type RuntimeNode, type Instance } from "./types";
import { Capacity, InstanceTable, NodeTable, PoolTable, type RuntimeAction } from "./runtime-tables";
import { NodeForm, PoolForm } from "./runtime-forms";
import { RecoveryModal } from "./recovery-modal";
import { runtimePages, type RuntimePageKind } from "./runtime-config";

type Confirm = { item: Pool | RuntimeNode; action: "toggle" | "delete" };
type Editor = { kind: "pool"; pool?: Pool } | { kind: "node"; pool: Pool; node?: RuntimeNode };

/** Mounts an independent state and cache scope for each fixed management API. */
export function RuntimePage({ api, kind = "workspace" }: { api: Api; kind?: RuntimePageKind }) {
  return <RuntimeResources key={kind} api={api} kind={kind}/>;
}

/** Navigates from scoped pools to nodes and managed instances. */
function RuntimeResources({ api, kind }: { api: Api; kind: RuntimePageKind }) {
  const t = useT();
  const permissions = usePermissions();
  const view = runtimePages[kind], base = view.base;
  const client = useQueryClient();
  const canRecover = kind === "workspace" && permissions["pool.read"] && permissions["node.read"] && permissions["node.recover"];
  const [recover, setRecover] = useState(false);
  const [poolId, setPool] = useState<string>();
  const [nodeId, setNode] = useState<string>();
  const [editor, edit] = useState<Editor>();
  const [confirm, ask] = useState<Confirm>();
  const [detail, setDetail] = useState<Instance>();
  const [notice, setNotice] = useState<{ name: string; healthy: boolean }>();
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
    setNotice(variables.action === "check" && result && "healthy" in result ? { name: result.name, healthy: result.healthy } : undefined);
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
      description={node ? t("sandboxes.viewInstancesAndAllocatedCapacityOn") : pool ? t("sandboxes.poolLeaseSummary", { mode: modeText[pool.mode], lease: leaseText(pool.defaultLeaseSeconds), maximum: leaseText(pool.maxLeaseSeconds) }) : view.description}
      extra={node ? <Button onClick={() => setNode(undefined)}>{t("sandboxes.backToNodes")}</Button> : pool ? pool.active && permissions["node.manage"] && <Button type="primary" onClick={() => edit({ kind:"node",pool })}>{t("sandboxes.connectNode")}</Button> :
        <Space wrap>{canRecover && <Button onClick={() => setRecover(true)}>{t("sandboxes.recoverInstances")}</Button>}{firstPool && permissions["node.manage"] && <Button onClick={() => edit({ kind:"node",pool:firstPool })}>{t("sandboxes.connectNode")}</Button>}{permissions["pool.manage"] && <Button type="primary" onClick={() => edit({ kind:"pool" })}>{t("sandboxes.newPool")}</Button>}</Space>}/>
    {poolId && <Space wrap aria-label={t("common.fieldLabel", { group: view.title, field: t("sandboxes.navigation") })}><Button type="link" onClick={() => openPool()}>{view.title}</Button> / {nodeId ?
      <><Button type="link" onClick={() => setNode(undefined)}>{pool?.name ?? poolId}</Button> / {node?.name ?? nodeId}</> : pool?.name ?? poolId}</Space>}
    {error && <Alert type="error" title={<FailureText failure={error}/>}/>}
    {notice && <Alert type="info" title={notice.name + (notice.healthy ? t("sandboxes.connected") : t("sandboxes.connectionFailed"))} closable/>}
    {pool && !pool.active && <Alert type="warning" title={t("sandboxes.poolPausedForNewAllocationsExisting")}/>}
    {nodeId ? <>{node && <Alert type="info" title={modeText[node.mode]} description={<Capacity item={node}/>}/>}
      <InstanceTable kind={kind} data={instances.data} loading={instances.isPending} onView={setDetail}/></> :
      poolId && pool ? <>{pool.protected && <Alert type="info" title={t("sandboxes.configureBuiltInResourcesAndToggle")}/>}
        <NodeTable pool={pool} data={nodes.data} loading={nodes.isPending} onView={n => setNode(n.id)} onAction={act} busy={mutation.isPending}/></> :
        <><div className="ms-toolbar"><Input aria-label={t("sandboxes.searchPools")} placeholder={t("sandboxes.searchPoolNamesOrTags")} allowClear value={search} onChange={e => setSearch(e.target.value)} style={{ width:260,maxWidth:"100%" }}/>
          <Select aria-label={t("sandboxes.filterTags")} placeholder={t("sandboxes.allTags")} allowClear value={tagFilter} onChange={setTagFilter} style={{ minWidth:160,maxWidth:"100%" }} options={tags.map(value => ({ value,label:value }))}/></div>
          <PoolTable data={filteredPools} loading={pools.isPending} onView={p => openPool(p.id)} onAction={act} busy={mutation.isPending}/></>}
    {canRecover && recover && <RecoveryModal api={api} base={base} onClose={() => setRecover(false)} onDone={refresh}/>}
    {editor?.kind === "pool" && <PoolForm api={api} kind={kind} pool={editor.pool} onClose={() => edit(undefined)} onSaved={poolSaved}/>}
    {editor?.kind === "node" && <NodeForm api={api} kind={kind} pools={pools.data ?? []} initialPool={editor.pool} node={editor.node} onClose={() => edit(undefined)} onSaved={done}/>}
    {confirm && <Modal open title={confirm.action === "delete" ? t("sandboxes.removeResource") : confirm.item.active ? t("sandboxes.pauseAllocations") : t("sandboxes.resumeAllocations")} okText={t("common.confirm")} okButtonProps={{ danger:confirm.action === "delete" }}
      onOk={() => mutation.mutate(confirm)} confirmLoading={mutation.isPending} onCancel={() => { if (!mutation.isPending) { ask(undefined); mutation.reset(); } }}>
      <p>{confirm.item.name} · {confirm.action === "delete" ? t("sandboxes.onlyRemoveNonBuiltInResources") :
        confirm.item.active ? t("sandboxes.pauseNewAllocationsExistingLeasesContinue") : t("sandboxes.acceptNewInstanceAllocations")}</p>
      {mutation.error && <Alert type="error" title={<FailureText failure={mutation.error}/>}/>}
    </Modal>}
    {detail && <WorkDrawer footer={null} open title={t("sandboxes.instanceDetails")} size="min(450px,100vw)" onClose={() => setDetail(undefined)}>
      <Descriptions column={1} size="small" items={Object.entries({
        [t("sandboxes.instanceId")]:detail.id, [t("common.status")]:instanceStateText(detail.state), [t("sandboxes.pool")]:pool?.name, [t("sandboxes.node")]:node?.name, [t("sandboxes.expires")]:dateText(detail.expiresAt),
        ...(kind === "workspace" ? { [t("common.workspace2")]:detail.workspaceId ?? t("sandboxes.noLinkedWorkspace") } : {}),
        ...(detail.instanceId ? { [t("sandboxes.clusterId")]:detail.instanceId, [t("sandboxes.nativeInstance")]:detail.providerId ?? t("sandboxes.unconfirmed") } : {}),
        ...(detail.workspaceId ? { [t("common.organization")]:detail.organizationId, [t("common.member")]:detail.member?.name ?? detail.memberId, [t("identity.email")]:detail.member?.email } : {}),
        CPU:(detail.resources?.cpu ?? t("common.unknown")) + t("sandboxes.cores2"), [t("sandboxes.memory")]:(detail.resources?.memoryMb ?? t("common.unknown")) + " MiB", [t("sandboxes.reservedStorage")]:(detail.resources?.diskGb ?? t("common.unknown")) + " GiB",
      }).map(([label,children]) => ({ key:label,label,children }))}/>
    </WorkDrawer>}
  </section>;
}
