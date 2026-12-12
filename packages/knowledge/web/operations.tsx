import { Alert, Button, Checkbox, Descriptions, Empty, Form, Input, Modal, Radio, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePermissions, TableDateTime, usePageLeaveRegistration, type BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeOperation } from "../contracts";
import type { NativeAction } from "./presentation";
import { canResolveOperation, knowledgePath, resolutionPayload } from "./view";

const operationNames: Record<string, string> = { file: "上传文件", text: "添加文本", url: "导入网页", retry: "重试处理",
  "text-update": "编辑文本", replace: "替换资料", delete: "删除资料", create: "复制配置新建库", associate: "关联已有库" };
const statusNames: Record<string, string> = { started: "执行已开始 · 待核实", unknown: "结果未知", failed: "执行失败", pending: "待处理",
  waiting: "等待处理结果", uploaded: "已上传 · 等待核实", deleting: "清理中", abandoning: "正在核实停止跟进", complete: "已完成",
  created: "已创建 · 等待关联", resolved: "已核实恢复", abandoned: "已停止跟进", rejected: "尚未执行" };

/** Shows actual task status and safe locators without copying content or interpreting unknown outcomes as success. */
export function KnowledgeOperations({ api, resourceId, configured, onNative, nativeDisabled }: {
  api: BrowserApi; resourceId: string; configured: boolean; onNative: NativeAction; nativeDisabled: boolean;
}) {
  const permissions = usePermissions();
  const [selected, setSelected] = useState<KnowledgeOperation>();
  const operations = useQuery({ queryKey: [knowledgePath, resourceId, "operations"],
    queryFn: () => api<{ items: KnowledgeOperation[] }>(`${knowledgePath}/${resourceId}/operations`),
    refetchInterval: query => query.state.data?.items.some(item => canResolveOperation(item.status) || item.status === "abandoning") ? 3000 : false });
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <div className="knowledge-section-heading"><Typography.Title level={5}>资料操作与恢复</Typography.Title>
      <Space wrap>{permissions["knowledge.native"] && <Button disabled={nativeDisabled} onClick={() => onNative(resourceId)}>去 WeKnora 核实 ↗</Button>}
        <Button loading={operations.isFetching} onClick={() => void operations.refetch()}>刷新任务</Button></Space></div>
    <Typography.Paragraph type="secondary">显示平台任务的真实结果。未知或中断的写入需先到 WeKnora 核实；核实操作仍由服务端检查，不能跳过维护。</Typography.Paragraph>
    {operations.error && <Alert type="error" showIcon title={operations.error.message} action={<Button onClick={() => void operations.refetch()}>重试读取</Button>}/>}
    <Table<KnowledgeOperation> rowKey="id" size="small" pagination={{ hideOnSinglePage: true, pageSize: 10 }} loading={operations.isPending}
      scroll={{ x: 830 }} dataSource={operations.isError ? [] : operations.data?.items} locale={{ emptyText: operations.isError ? "任务读取失败" : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无资料操作任务"/> }} columns={[
        { title: "操作 / 任务 ID", width: 230, render: (_, operation) => <><strong>{operationNames[operation.kind] ?? operation.kind}</strong><div className="ms-cell-note knowledge-break">{operation.id}</div></> },
        { title: "真实状态", width: 150, render: (_, operation) => <Tag color={operation.status === "failed" || operation.status === "unknown" ? "error"
          : ["complete", "resolved", "abandoned"].includes(operation.status) ? "success" : "warning"}>{statusNames[operation.status] ?? operation.status}</Tag> },
        { title: "资料标识", width: 210, render: (_, operation) => <div className="knowledge-break">
          <div>原资料：{operation.targetId ?? "—"}</div><div className="ms-cell-note">新资料：{operation.upstreamId ?? "—"}</div>
        </div> },
        { title: "更新时间", width: 125, render: (_, operation) => <TableDateTime value={operation.updatedAt}/> },
        { title: "操作", width: 115, fixed: "right", render: (_, operation) => <Space size={8} wrap>
          {canResolveOperation(operation.status) ? permissions["knowledge.write"] && <Button type="link" disabled={!configured} onClick={() => setSelected(operation)}>核实恢复</Button> : "—"}
        </Space> },
      ]}/>
    {selected && <ResolveOperationDialog key={selected.id} api={api} resourceId={resourceId} operation={selected} configured={configured}
      onClose={() => setSelected(undefined)} onNative={onNative} nativeDisabled={nativeDisabled}/>}
  </Space>;
}

/** Requires a specific administrator decision before the server verifies an interrupted native operation. */
function ResolveOperationDialog({ api, resourceId, operation: openedOperation, configured, onClose, onNative, nativeDisabled }: {
  api: BrowserApi; resourceId: string; operation: KnowledgeOperation; configured: boolean; onClose: () => void; onNative: NativeAction; nativeDisabled: boolean;
}) {
  const permissions = usePermissions();
  const client = useQueryClient();
  const [operation, setOperation] = useState(openedOperation);
  const [decision, setDecision] = useState<"verified" | "abandon">();
  const [upstreamId, setUpstreamId] = useState(openedOperation.upstreamId ?? "");
  const [verifiedNative, setVerifiedNative] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [entry, setEntry] = useState<KnowledgeEntry>();
  const reload = useMutation({ mutationFn: async () => {
    const [current, tasks] = await Promise.all([api<KnowledgeEntry>(`${knowledgePath}/${resourceId}`), api<{ items: KnowledgeOperation[] }>(`${knowledgePath}/${resourceId}/operations`)]);
    setEntry(current);
    setOperation(tasks.items.find(item => item.id === operation.id) ?? operation);
    setVerifiedNative(false);
    setConfirmCleanup(false);
  } });
  const current = useQuery({ queryKey: [knowledgePath, resourceId, "resolution", operation.id], staleTime: 0,
    queryFn: () => api<KnowledgeEntry>(`${knowledgePath}/${resourceId}`) });
  useEffect(() => { if (!entry && current.data) setEntry(current.data); }, [entry, current.data]);
  const reviewedEntry = entry;
  const replacementAbandon = operation.kind === "replace" && decision === "abandon";
  const additive = ["file", "text", "url"].includes(operation.kind);
  const abandonLabel = operation.kind === "replace" ? "删除核实的新件并保留原件，停止跟进"
    : additive ? "停止平台跟进，保留可能已创建的原生资料" : "停止平台跟进，保留当前原生状态";
  const save = useMutation({ mutationFn: async () => {
    if (!reviewedEntry || !configured || !decision || !verifiedNative) throw new Error("请先核实原生结果并明确选择恢复方式。");
    if (replacementAbandon && (!upstreamId.trim() || !confirmCleanup)) throw new Error("请填写经核实的实际新资料 ID，并明确确认删除新件、保留原件。");
    return api(`${knowledgePath}/${resourceId}/operations/${operation.id}/resolve`, "POST", resolutionPayload(reviewedEntry.revision, decision, upstreamId));
  }, onSuccess: async () => { await client.invalidateQueries({ queryKey: [knowledgePath] }); onClose(); } });
  usePageLeaveRegistration(true, { dirty: false, pending: save.isPending || reload.isPending });
  const busy = save.isPending || reload.isPending;
  return <Modal open title="核实上游操作结果" onCancel={onClose} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}
    okText={replacementAbandon ? "删除新件并停止跟进" : decision === "abandon" ? "确认停止跟进" : "提交核实"} cancelText="取消" confirmLoading={save.isPending} cancelButtonProps={{ disabled: busy }}
    okButtonProps={{ disabled: busy || !reviewedEntry || !configured || !verifiedNative || !decision || !canResolveOperation(operation.status)
      || replacementAbandon && (!upstreamId.trim() || !confirmCleanup), danger: replacementAbandon }}
    onOk={() => save.mutate()}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      <Alert type="warning" showIcon title="先去 WeKnora 核实，再提交明确决定"
        description="不得猜测资料 ID。仍在处理、归属不符或证据不足时，服务端会拒绝恢复并保留维护屏障；这不会强制将未知操作标成成功。"/>
      {permissions["knowledge.native"] && <Button disabled={nativeDisabled || busy} onClick={() => onNative(resourceId)}>在 WeKnora 核实 ↗</Button>}
      <Descriptions size="small" column={1} items={[
        { key: "operation", label: "任务", children: <span className="knowledge-break">{operationNames[operation.kind] ?? operation.kind} · {operation.id}</span> },
        { key: "status", label: "当前状态", children: statusNames[operation.status] ?? operation.status },
        { key: "target", label: "原资料 ID", children: <span className="knowledge-break">{operation.targetId ?? "—"}</span> },
      ]}/>
      {(save.error || current.error || reload.error) && <Alert type="error" showIcon title={(save.error ?? current.error ?? reload.error)?.message}
        description="当前选择和资料 ID 保留。可读取最新修订与任务状态，重新核对后再提交。"
        action={<Button disabled={busy} onClick={() => { save.reset(); reload.mutate(); }}>读取最新状态</Button>}/>}
      <Form layout="vertical" disabled={busy}>
        <Form.Item label="核实结论" required><Radio.Group value={decision} onChange={event => { setDecision(event.target.value); setVerifiedNative(false); setConfirmCleanup(false); }}>
          <Space orientation="vertical"><Radio value="verified">核实已完成</Radio><Radio value="abandon">{abandonLabel}</Radio></Space>
        </Radio.Group></Form.Item>
        {decision && <Form.Item label="实际新资料 ID（操作产生新资料时填写）" required={replacementAbandon}
          extra={replacementAbandon ? "删除替换新件前必须核实其真实 ID、归属和删除权限；不能猜测 ID，也不能以放弃为由清除未知新件的维护限制。"
            : "只填写在 WeKnora 核实过且属于本库的真实资料 ID；未取得实际 ID 时可留空，由服务端核实是否允许此决定。"}>
          <Input value={upstreamId} onChange={event => { setUpstreamId(event.target.value); setVerifiedNative(false); setConfirmCleanup(false); }} placeholder="不要猜测或填写其他库的资料 ID"/>
        </Form.Item>}
        {decision === "abandon" && <Alert type="warning" showIcon title={replacementAbandon ? "将删除核实的新资料，保留原资料" : "只停止平台跟进，不取消原生处理"}
          description={replacementAbandon ? "服务端会核验新件归属、当前状态与删除权限，确认新件删除且原件安全后才允许恢复。无法核实或仍在处理时会拒绝，保留维护屏障。删除新件后无法撤销。"
            : additive ? "可能已经创建的原生资料全部保留；不会删除，也不会重放请求。不代表原请求未执行，原生处理可能继续。可以不填写新资料 ID。"
              : "保留当前原生状态，不会自动回滚，也不会取消已经开始的原生处理。是否可以恢复访问仍由服务端核验。"}/>}
        <Checkbox checked={verifiedNative} onChange={event => setVerifiedNative(event.target.checked)}>我已在 WeKnora 核实此操作的实际结果</Checkbox>
        {replacementAbandon && <Checkbox checked={confirmCleanup} onChange={event => setConfirmCleanup(event.target.checked)}>
          我确认删除上述实际新资料，保留原资料；删除后无法撤销
        </Checkbox>}
      </Form>
      {reload.isSuccess && <Typography.Text type="secondary">已更新平台修订与任务状态，请重新确认核实结论。</Typography.Text>}
    </Space>
  </Modal>;
}
