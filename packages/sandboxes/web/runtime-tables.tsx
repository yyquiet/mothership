import { Button, Space, Table, Tag } from "antd";
import { TableDateTime } from "@mothership/ui";
import { leaseText, modeText, type Instance, type Pool, type RuntimeNode } from "./types";

export type RuntimeAction = "edit" | "toggle" | "delete" | "check";
type TableProps<T> = { data?: T[]; loading: boolean; onView: (r: T) => void; onAction: (r: T, action: RuntimeAction) => void; busy: boolean };
const count = (r: Pool | RuntimeNode) => r.countInventoryComplete ? String(r.allocatedCount) : "至少 " + r.allocatedCount + "（清单不完整）";

/** Count pools expose only quantities. Storage usage includes stopped and retained data. */
export function Capacity({ item }: { item: Pool | RuntimeNode }) {
  if (item.mode === "count") return <>{count(item)} / {"capacityCount" in item ? item.capacityCount : item.maxSandboxes}</>;
  const r = "capacityCount" in item ? item.resources : item;
  if (!r?.capacity || !r.allocated) return <>未知</>;
  return <>CPU {r.allocated.cpu} / {r.capacity.cpu} 核<small className="ms-cell-note">内存 {r.allocated.memoryMb} / {r.capacity.memoryMb} MiB</small>
    <small className="ms-cell-note">存储预留 {r.reservedDiskGb} / {r.capacity.diskGb} GiB</small>
    {!r.inventoryComplete && <small className="ms-cell-note">仅列已知用量，请核对节点清单</small>}</>;
}
function Links<T extends Pool | RuntimeNode>({ item, onView, onAction, busy }: Pick<TableProps<T>, "onView"|"onAction"|"busy"> & { item: T }) {
  const node = "poolId" in item;
  return <Space size={8} wrap><Button type="link" onClick={() => onView(item)}>{node ? "查看实例" : "查看节点"}</Button>
    {!item.protected && <>{node && <Button type="link" disabled={busy} onClick={() => onAction(item,"check")}>检查连接</Button>}
      <Button type="link" disabled={busy} onClick={() => onAction(item,"edit")}>修改</Button><Button type="link" disabled={busy} onClick={() => onAction(item,"toggle")}>{item.active ? "停用调度" : "启用调度"}</Button>
      <Button type="link" disabled={busy} danger onClick={() => onAction(item,"delete")}>移除</Button></>}</Space>;
}
/** Lists all platform pools with capacity and lease policy. */
export function PoolTable(props: TableProps<Pool>) {
  return <Table rowKey="id" dataSource={props.data} loading={props.loading} scroll={{ x: 910 }} columns={[
    { title:"资源池",render:(_,p) => <><strong>{p.name}</strong><small className="ms-cell-note">{p.protected ? "内置只读" : p.active ? "接受分配" : "已停用调度"}</small></> },
    { title:"调度模式",render:(_,p) => modeText[p.mode] }, { title:"可分配节点 / 总数",render:(_,p) => p.availableNodeCount + " / " + p.nodeCount },
    { title:"已分配 / 容量",render:(_,p) => <Capacity item={p}/> }, { title:"使用期限",render:(_,p) => <>默认 {leaseText(p.defaultLeaseSeconds)}<small className="ms-cell-note">最长 {leaseText(p.maxLeaseSeconds)}</small></> },
    { title:"操作",fixed:"right",width:135,render:(_,p) => <Links {...props} item={p}/> },
  ]}/>;
}
/** Presents connection health independently of whether the node accepts scheduling. */
export function NodeTable(props: TableProps<RuntimeNode> & { pool: Pool }) {
  return <Table rowKey="id" dataSource={props.data} loading={props.loading} scroll={{ x: 750 }} columns={[
    { title:"节点",render:(_,n) => <><strong>{n.name}</strong> {n.protected && <Tag>内置只读</Tag>}<small className="ms-cell-note">{n.baseUrl}</small></> },
    { title:"连接 / 调度",render:(_,n) => <><Tag color={n.healthy ? "success" : "error"}>{n.healthy ? "在线" : "离线"}</Tag><small className="ms-cell-note">{n.active ? "接受分配" : "已停用调度"}</small></> },
    { title:"分配容量",render:(_,n) => <Capacity item={n}/> }, ...(props.pool.mode === "resources" ? [{ title:"运行实例", render:(_:unknown,n:RuntimeNode) => count(n) }] : []),
    { title:"操作",fixed:"right",width:135,render:(_,n) => <Links {...props} item={n}/> },
  ]}/>;
}
/** Lists mapped workspaces and independent instances without inferring unknown allocations. */
export function InstanceTable({ data, loading, onView }: Pick<TableProps<Instance>,"data"|"loading"|"onView">) {
  return <Table rowKey="id" dataSource={data} loading={loading} scroll={{ x: 820 }} columns={[
    { title:"成员工作台 / 实例",render:(_,i) => <>{i.member?.name ?? (i.workspaceId ? "已关联工作台" : "未关联工作台")}<small className="ms-cell-note">{i.id}</small></> },
    { title:"状态",render:(_,i) => i.state ?? "未知" },{ title:"资源配置",render:(_,i) => <>{i.resources?.cpu ?? "未知"} 核 / {i.resources?.memoryMb ?? "未知"} MiB<small className="ms-cell-note">存储预留 {i.resources?.diskGb ?? "未知"} GiB</small></> },
    { title:"到期时间",width:132,render:(_,i) => <TableDateTime value={i.expiresAt}/> },{ title:"操作",fixed:"right",width:94,render:(_,i) => <Button type="link" onClick={() => onView(i)}>查看详情</Button> },
  ]}/>;
}
