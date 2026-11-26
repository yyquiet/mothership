import { Alert, Button, Descriptions, Drawer, Space, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { dateText, stateLabels, workspaceStatus, type Api, type Workspace } from "./types";

/** Shows runtime readiness separately from DSH and polls unfinished operations. */
export function WorkspaceDetails({ api, base, workspace: w, poolName, onClose, onRetry, busy }: {
  api: Api; base: string; workspace: Workspace; poolName: string; onClose: () => void; onRetry: () => void; busy: boolean;
}) {
  const path = base + "/" + w.id + "/diagnostic";
  const diag = useQuery({ queryKey: [path], queryFn: () => api<{ workspace: Workspace; dsh: string }>(path), refetchInterval: w.operation ? 2500 : 10000 });
  const dsh: Record<string, string> = { ready: "可访问", failed: "启动失败", starting: "启动中", unavailable: "不可访问" };
  const pending = w.pendingConfig;
  return <Drawer title="工作台详情" open size="min(500px, 100vw)" onClose={onClose} extra={<Button onClick={() => void diag.refetch()} loading={diag.isFetching}>刷新诊断</Button>}>
    <Space orientation="vertical" size="middle" className="ms-full-width">
      <Descriptions column={1} size="small" items={Object.entries({
        成员: w.member?.name ?? w.memberId, 运行状态: workspaceStatus(w), 工作台标识: w.id, 资源池: poolName, 所在节点: w.nodeId ?? (w.migrationRequired ? "历史归属未记录" : "尚未调度"),
        工作台镜像: w.image, 资源配置: w.cpu + " 核 / " + w.memoryMb + " MiB / 存储预留 " + w.diskGb + " GiB", 到期时间: dateText(w.expiresAt),
        工作台数据: w.migrationRequired ? "需迁移" : "持久化", 最近更新: dateText(w.updatedAt),
      }).map(([label, children]) => ({ key: label, label, children }))}/>
      {pending && <Alert type="info" title="待应用配置" description={pending.image + " · " + pending.cpu + " 核 / " + pending.memoryMb + " MiB / " + pending.diskGb + " GiB · " + dateText(pending.expiresAt)}/>}
      {w.migrationRequired && <Alert type="warning" title="历史工作台需要迁移" description="尚未验证持久化位置，需先迁移数据，才能使用停止、重启和配置修改。"/>}
      {w.operation && <Alert type={w.error ? "warning" : "info"} title={workspaceStatus(w)} description="状态会自动刷新，服务端确认操作完成后更新。"/>}
      {w.error && <Alert type="error" title={w.error}/>}
      {w.operation && w.error && <Button onClick={onRetry} loading={busy}>重试操作</Button>}
      <strong>运行诊断</strong>
      {diag.error ? <Alert type="error" title={diag.error.message}/> : diag.data ?
        <Descriptions column={1} size="small" items={[{ key: "compute", label: "计算实例", children: stateLabels[diag.data.workspace.state] ?? diag.data.workspace.state },
          { key: "dsh", label: "DSH 服务", children: dsh[diag.data.dsh] ?? diag.data.dsh }]}/> : <Spin/>}
    </Space>
  </Drawer>;
}
