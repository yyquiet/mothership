import { translate, useT } from "@mothership/ui/i18n";
import { Button, Space, Table, Tag } from "antd";
import { TableDateTime, usePermissions } from "@mothership/ui";
import { instanceStateText, leaseText, modeText, type Instance, type Pool, type RuntimeNode } from "./types";
import type { RuntimePageKind } from "./runtime-config";

export type RuntimeAction = "edit" | "toggle" | "delete" | "check";
type TableProps<T> = { data?: T[]; loading: boolean; onView: (r: T) => void; onAction: (r: T, action: RuntimeAction) => void; busy: boolean };
const count = (r: Pool | RuntimeNode) => r.countInventoryComplete ? String(r.allocatedCount) : translate("sandboxes.atLeast") + r.allocatedCount + translate("sandboxes.partialInventory");

/** Count pools expose only quantities. Storage usage includes stopped and retained data. */
export function Capacity({ item }: { item: Pool | RuntimeNode }) {
  const t = useT();
  if (item.mode === "count") return <>{count(item)} / {"capacityCount" in item ? item.capacityCount : item.maxSandboxes}</>;
  const r = "capacityCount" in item ? item.resources : item;
  if (!r?.capacity || !r.allocated) return <>{t("common.unknown")}</>;
  return <>CPU {r.allocated.cpu} / {r.capacity.cpu} {t("sandboxes.cores3")}<small className="ms-cell-note">{t("sandboxes.memory")} {r.allocated.memoryMb} / {r.capacity.memoryMb} MiB</small>
    <small className="ms-cell-note">{t("sandboxes.reservedStorage")} {r.reservedDiskGb} / {r.capacity.diskGb} GiB</small>
    {!r.inventoryComplete && <small className="ms-cell-note">{t("sandboxes.knownUsageOnlyCheckNodeInventory")}</small>}</>;
}
function Links<T extends Pool | RuntimeNode>({ item, onView, onAction, busy }: Pick<TableProps<T>, "onView"|"onAction"|"busy"> & { item: T }) {
  const t = useT();
  const node = "poolId" in item;
  const permissions = usePermissions();
  const canManage = permissions[node ? "node.manage" : "pool.manage"];
  return <Space size={8} wrap>{permissions["node.read"] && <Button type="link" onClick={() => onView(item)}>{node ? t("sandboxes.viewInstances") : t("sandboxes.viewNodes")}</Button>}
    {canManage && <>{node && <Button type="link" disabled={busy} onClick={() => onAction(item,"check")}>{t("common.checkConnection")}</Button>}
      <Button type="link" disabled={busy} onClick={() => onAction(item,"edit")}>{t("common.edit2")}</Button><Button type="link" disabled={busy} onClick={() => onAction(item,"toggle")}>{item.active ? t("sandboxes.pauseAllocations") : t("sandboxes.resumeAllocations")}</Button>
      {!item.protected && <Button type="link" disabled={busy} danger onClick={() => onAction(item,"delete")}>{t("common.remove")}</Button>}</>}</Space>;
}
/** Lists all platform pools with capacity and lease policy. */
export function PoolTable(props: TableProps<Pool>) {
  const t = useT();
  return <Table rowKey="id" dataSource={props.data} loading={props.loading} scroll={{ x: 910 }} columns={[
    { title:t("sandboxes.poolTags"),render:(_,p) => <><strong>{p.name}</strong><small className="ms-cell-note">{p.active ? t("sandboxes.acceptingAllocations") : t("sandboxes.allocationsPaused")}</small><Space size={4} wrap>
      {p.protected && <Tag>{t("sandboxes.builtInProtected")}</Tag>}{p.tags.filter(t => !t.startsWith("usage:")).map(tag => <Tag key={tag}>{tag}</Tag>)}</Space></> },
    { title:t("sandboxes.schedulingMode"),render:(_,p) => modeText[p.mode] }, { title:t("sandboxes.availableTotalNodes"),render:(_,p) => p.availableNodeCount + " / " + p.nodeCount },
    { title:t("sandboxes.allocatedCapacity"),render:(_,p) => <Capacity item={p}/> }, { title:t("sandboxes.lease"),render:(_,p) => <>{t("sandboxes.default2")} {leaseText(p.defaultLeaseSeconds)}<small className="ms-cell-note">{t("sandboxes.maximum2")} {leaseText(p.maxLeaseSeconds)}</small></> },
    { title:t("common.actions"),fixed:"right",width:135,render:(_,p) => <Links {...props} item={p}/> },
  ]}/>;
}
/** Presents connection health independently of whether the node accepts scheduling. */
export function NodeTable(props: TableProps<RuntimeNode> & { pool: Pool }) {
  const t = useT();
  return <Table rowKey="id" dataSource={props.data} loading={props.loading} scroll={{ x: 750 }} columns={[
    { title:t("sandboxes.node"),render:(_,n) => <><strong>{n.name}</strong> {n.protected && <Tag>{t("sandboxes.builtInProtected")}</Tag>}<small className="ms-cell-note">{n.baseUrl}</small></> },
    { title:t("sandboxes.connectionScheduling"),render:(_,n) => <><Tag color={n.healthy ? "success" : "error"}>{n.healthy ? t("sandboxes.online") : t("sandboxes.offline")}</Tag><small className="ms-cell-note">{!props.pool.active ? t("sandboxes.poolAllocationsPaused") : n.active ? t("sandboxes.acceptingAllocations") : t("sandboxes.allocationsPaused")}</small></> },
    { title:t("sandboxes.capacity"),render:(_,n) => <Capacity item={n}/> }, ...(props.pool.mode === "resources" ? [{ title:t("sandboxes.runningInstances"), render:(_:unknown,n:RuntimeNode) => count(n) }] : []),
    { title:t("common.actions"),fixed:"right",width:135,render:(_,n) => <Links {...props} item={n}/> },
  ]}/>;
}
/** Lists mapped workspaces and independent instances without inferring unknown allocations. */
export function InstanceTable({ data, loading, onView, kind = "workspace" }: Pick<TableProps<Instance>,"data"|"loading"|"onView"> & { kind?: RuntimePageKind }) {
  const t = useT();
  return <Table rowKey="id" dataSource={data} loading={loading} scroll={{ x: 820 }} columns={[
    { title:kind === "tool" ? t("sandboxes.sandboxInstances") : t("sandboxes.memberWorkspaceInstance"),render:(_,i) => <>{kind === "tool" ? i.instanceId ?? i.id : i.member?.name ?? (i.workspaceId ? t("sandboxes.linkedWorkspace") : t("sandboxes.noLinkedWorkspace"))}<small className="ms-cell-note">{i.id}</small></> },
    { title:t("common.status"),render:(_,i) => <Tag color={i.state === "active" ? "success" : i.state === "uncertain" ? "warning" : "default"}>{instanceStateText(i.state)}</Tag> },{ title:t("sandboxes.resources"),render:(_,i) => <>{i.resources?.cpu ?? t("common.unknown")} {t("sandboxes.cores")} {i.resources?.memoryMb ?? t("common.unknown")} MiB<small className="ms-cell-note">{t("sandboxes.reservedStorage")} {i.resources?.diskGb ?? t("common.unknown")} GiB</small></> },
    { title:t("sandboxes.expires"),width:132,render:(_,i) => <TableDateTime value={i.expiresAt}/> },{ title:t("common.actions"),fixed:"right",width:94,render:(_,i) => <Button type="link" onClick={() => onView(i)}>{t("common.viewDetails")}</Button> },
  ]}/>;
}
