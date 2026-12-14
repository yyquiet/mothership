import { newRequestId } from "@mothership/api/client";
import { Alert, Button, Input, Modal, Select, Space, Table, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePermissions, TableDateTime, usePageLeaveRegistration, type BrowserApi } from "@mothership/ui";
import type { KnowledgeDocument, KnowledgeEntry } from "../contracts";
import { BatchResults, DocumentStatus } from "./presentation";
import { byteSize, documentQuery, knowledgePath, runBatch, type BatchItem } from "./view";

export type DocumentOperation = { operation: "delete" | "retry"; documents: KnowledgeDocument[] };

/** Lists live native documents with query-scoped selection and per-item batch recovery. */
export function DocumentList({ api, entry, canWrite, onAdd, onOpen, onOperation }: {
  api: BrowserApi; entry: KnowledgeEntry; canWrite: boolean; onAdd: () => void; onOpen: (id: string) => void;
  onOperation: (operation: DocumentOperation) => void;
}) {
  const permissions = usePermissions();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<string[]>([]);
  const parameters = documentQuery(page, query, status);
  const documents = useQuery({ queryKey: [knowledgePath, entry.id, "documents", parameters],
    queryFn: ({ signal }) => api.page<KnowledgeDocument>(`${knowledgePath}/${entry.id}/documents`, parameters, signal),
    refetchInterval: query => query.state.data?.data.some(item => item.status === "processing" || item.status === "deleting") ? 3000 : false });
  const selected = (documents.data?.data ?? []).filter(item => selection.includes(item.id));
  function changed() { setPage(1); setSelection([]); }
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <div className="knowledge-section-heading"><Typography.Text type="secondary">资料来自 WeKnora；处理进度会自动刷新。</Typography.Text>
      {permissions["knowledge.write"] && <Button type="primary" disabled={!canWrite} onClick={onAdd}>添加资料</Button>}</div>
    <div className="ms-toolbar">
      <Input allowClear aria-label="搜索资料" placeholder="搜索资料标题" className="knowledge-search" value={query}
        onChange={event => { setQuery(event.target.value); changed(); }}/>
      <Select aria-label="资料处理状态" value={status} className="knowledge-status-filter" onChange={value => { setStatus(value); changed(); }} options={[
        { value: "", label: "全部状态" }, { value: "ready", label: "已就绪" }, { value: "processing", label: "处理中" },
        { value: "failed", label: "处理失败" }, { value: "deleting", label: "删除中" },
      ]}/>
      <Button onClick={() => void documents.refetch()} loading={documents.isFetching}>刷新</Button>
    </div>
    {documents.error && <Alert type="error" showIcon title={documents.error.message} description="未把读取失败当作空资料列表。"
      action={<Button onClick={() => void documents.refetch()}>重试</Button>}/>}
    {selection.length > 0 && <Space wrap><Typography.Text>已选 {selected.length} 份</Typography.Text>
      {permissions["knowledge.write"] && <Button disabled={!canWrite || !selected.some(item => item.canRetry)} onClick={() => onOperation({ operation: "retry", documents: selected.filter(item => item.canRetry) })}>批量重试</Button>}
      {permissions["knowledge.write"] && <Button danger disabled={!canWrite || !selected.length} onClick={() => onOperation({ operation: "delete", documents: selected })}>批量删除</Button>}
      <Button onClick={() => setSelection([])}>取消选择</Button></Space>}
    <Table<KnowledgeDocument> rowKey="id" size="small" loading={documents.isPending} dataSource={documents.isError ? [] : documents.data?.data}
      scroll={{ x: 920 }} rowSelection={permissions["knowledge.write"] ? { selectedRowKeys: selection, onChange: ids => setSelection(ids.map(String)),
        getCheckboxProps: item => ({ disabled: !canWrite || item.status === "deleting" }) } : undefined}
      locale={{ emptyText: documents.isError ? "资料读取失败" : query || status ? "没有匹配的资料" : "暂无资料，添加后等待处理就绪" }}
      pagination={{ current: page, total: documents.data?.pagination.total ?? 0, pageSize: documents.data?.pagination.pageSize ?? 20, showSizeChanger: false,
        onChange: value => { setPage(value); setSelection([]); }, hideOnSinglePage: true }} columns={[
        { title: "资料标题", width: 240, render: (_, item) => <Button type="link" className="knowledge-name" onClick={() => onOpen(item.id)}>{item.title}</Button> },
        { title: "来源", width: 90, render: (_, item) => ({ file: "文件", text: "文本", url: "网页" })[item.source] },
        { title: "处理状态", width: 180, render: (_, item) => <DocumentStatus document={item}/> },
        { title: "大小", width: 90, render: (_, item) => byteSize(item.size) },
        { title: "更新时间", width: 125, render: (_, item) => <TableDateTime value={item.updatedAt}/> },
        { title: "操作", width: 160, fixed: "right", render: (_, item) => <Space size={8} wrap>
          <Button type="link" onClick={() => onOpen(item.id)}>查看</Button>
          {item.canRetry && permissions["knowledge.write"] && <Button type="link" disabled={!canWrite} onClick={() => onOperation({ operation: "retry", documents: [item] })}>重试</Button>}
          {permissions["knowledge.write"] && <Button type="link" danger disabled={!canWrite || item.status === "deleting"} onClick={() => onOperation({ operation: "delete", documents: [item] })}>删除</Button>}
        </Space> },
      ]}/>
  </Space>;
}

/** Keeps a batch confirmation open after partial failure so successful native writes are never repeated. */
export function DocumentOperationDialog({ api, resourceId, operation, onClose, onDeleted }: {
  api: BrowserApi; resourceId: string; operation: DocumentOperation; onClose: () => void; onDeleted: (ids: string[]) => void;
}) {
  const client = useQueryClient();
  const [items, setItems] = useState<BatchItem<KnowledgeDocument>[]>(() => operation.documents.map(document => ({
    id: document.id, label: document.title, value: document, requestId: newRequestId(), state: "queued",
  })));
  const [started, setStarted] = useState(false);
  const save = useMutation({ mutationFn: async () => {
    setStarted(true);
    const results = await runBatch(items, item => api<{ processing?: boolean; status?: KnowledgeDocument["status"] }>(`${knowledgePath}/${resourceId}/documents/${item.id}${operation.operation === "retry" ? "/retry" : ""}`,
      operation.operation === "retry" ? "POST" : "DELETE", { requestId: item.requestId }), setItems,
      result => operation.operation === "delete" ? result.processing === true : result.status !== "ready");
    await client.invalidateQueries({ queryKey: [knowledgePath] });
    if (operation.operation === "delete") onDeleted(results.filter(item => item.state === "succeeded").map(item => item.id));
  } });
  usePageLeaveRegistration(true, { dirty: false, pending: save.isPending });
  const waiting = items.find(item => item.state === "waiting");
  const progress = useQuery({ queryKey: [knowledgePath, resourceId, "batch-progress", waiting?.id, waiting?.requestId], enabled: !!waiting,
    refetchInterval: 2500, queryFn: async ({ signal }) => {
      const entry = await api<KnowledgeEntry>(`${knowledgePath}/${resourceId}`, "GET", undefined, signal);
      if (entry.maintenance) return { pending: true };
      // A preview can reject a processing document; only a full native listing proves deletion.
      for (let page = 1; ; page++) {
        const { data, pagination } = await api.page<KnowledgeDocument>(`${knowledgePath}/${resourceId}/documents`, { page, pageSize: 50 }, signal);
        const document = data.find(document => document.id === waiting!.id);
        if (document) return { pending: document.status === "processing" || document.status === "deleting", document };
        if (page * pagination.pageSize >= pagination.total) return { pending: false };
      }
    } });
  useEffect(() => {
    if (!waiting || !progress.data || progress.data.pending) return;
    const document = progress.data.document;
    const succeeded = operation.operation === "delete" ? !document : document?.status === "ready";
    setItems(previous => previous.map(item => item.id !== waiting.id ? item : { ...item, state: succeeded ? "succeeded" : "failed",
      requestId: !succeeded && document?.status === "failed" ? newRequestId() : item.requestId,
      error: succeeded ? undefined : document?.error ?? (document ? "上游资料仍存在，未确认完成，请核对后重试。" : "资料当前不存在，请刷新列表核对。") }));
    if (succeeded && operation.operation === "delete") onDeleted([waiting.id]);
    void client.invalidateQueries({ queryKey: [knowledgePath, resourceId, "documents"] });
  }, [progress.data, waiting?.id]);
  const complete = started && items.every(item => item.state === "succeeded");
  const title = operation.operation === "delete" ? "删除资料" : "重试处理";
  return <Modal open title={`${title} · ${items.length} 份`} onCancel={onClose} closable={!save.isPending}
    mask={{ closable: !save.isPending }} keyboard={!save.isPending} footer={<Space wrap>
      <Button onClick={onClose} disabled={save.isPending}>{complete ? "完成" : "关闭"}</Button>
      {!complete && <Button disabled={!!waiting} danger={operation.operation === "delete"} type="primary" loading={save.isPending} onClick={() => save.mutate()}>
        {waiting ? "等待上游处理" : started ? items.some(item => item.state === "queued") ? "继续提交剩余项" : "仅重试失败项" : title}</Button>}
    </Space>}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {!started && <Alert showIcon type={operation.operation === "delete" ? "warning" : "info"} title={operation.operation === "delete" ? "删除后无法撤销" : "按当前上游配置重新处理"}
        description={operation.operation === "delete" ? "旧内容将失效。清理期间可能暂停整库检索，核实上游完成后才移除。" : "只提交可重试资料；已接收不等于处理就绪。"}/>}
      {save.error && <Alert type="error" showIcon title={save.error.message}/>}
      {progress.error && waiting && <Alert type="error" showIcon title={progress.error.message} description="尚未核实上游结果，继续保留等待状态。"/>}
      <BatchResults items={items} successText="已核实完成"/>
      {waiting && <Typography.Text type="secondary">当前项正在上游处理，稍后自动核实。后续项尚未提交，处理完成后可继续。</Typography.Text>}
      {started && !complete && !save.isPending && !waiting && <Typography.Text type="warning">已完成项不会重复提交；可继续剩余项或重试失败项。</Typography.Text>}
      {complete && <Alert type="success" title={operation.operation === "delete" ? "逐项删除已完成" : "已接收重试请求，请查看处理进度"}/ >}
    </Space>
  </Modal>;
}
