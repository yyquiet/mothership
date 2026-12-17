import { errorMessage, useT } from "@mothership/ui/i18n";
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
  const t = useT();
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
    <div className="knowledge-section-heading"><Typography.Text type="secondary">{t("knowledge.documentsComeFromWeknoraProgressRefreshes")}</Typography.Text>
      {permissions["knowledge.write"] && <Button type="primary" disabled={!canWrite} onClick={onAdd}>{t("knowledge.addDocuments2")}</Button>}</div>
    <div className="ms-toolbar">
      <Input allowClear aria-label={t("knowledge.searchDocuments")} placeholder={t("knowledge.searchTitles")} className="knowledge-search" value={query}
        onChange={event => { setQuery(event.target.value); changed(); }}/>
      <Select aria-label={t("knowledge.documentStatus")} value={status} className="knowledge-status-filter" onChange={value => { setStatus(value); changed(); }} options={[
        { value: "", label: t("common.allStatuses") }, { value: "ready", label: t("knowledge.ready") }, { value: "processing", label: t("common.processing") },
        { value: "failed", label: t("knowledge.processingFailed") }, { value: "deleting", label: t("knowledge.deleting") },
      ]}/>
      <Button onClick={() => void documents.refetch()} loading={documents.isFetching}>{t("common.refresh")}</Button>
    </div>
    {documents.error && <Alert type="error" showIcon title={errorMessage(documents.error)} description={t("knowledge.documentListUnavailableContentsUnknown")}
      action={<Button onClick={() => void documents.refetch()}>{t("common.retry")}</Button>}/>}
    {selection.length > 0 && <Space wrap><Typography.Text>{t("common.selected")} {selected.length} {t("knowledge.documents")}</Typography.Text>
      {permissions["knowledge.write"] && <Button disabled={!canWrite || !selected.some(item => item.canRetry)} onClick={() => onOperation({ operation: "retry", documents: selected.filter(item => item.canRetry) })}>{t("knowledge.retrySelected")}</Button>}
      {permissions["knowledge.write"] && <Button danger disabled={!canWrite || !selected.length} onClick={() => onOperation({ operation: "delete", documents: selected })}>{t("knowledge.deleteSelected")}</Button>}
      <Button onClick={() => setSelection([])}>{t("common.clearSelection")}</Button></Space>}
    <Table<KnowledgeDocument> rowKey="id" size="small" loading={documents.isPending} dataSource={documents.isError ? [] : documents.data?.data}
      scroll={{ x: 920 }} rowSelection={permissions["knowledge.write"] ? { selectedRowKeys: selection, onChange: ids => setSelection(ids.map(String)),
        getCheckboxProps: item => ({ disabled: !canWrite || item.status === "deleting" }) } : undefined}
      locale={{ emptyText: documents.isError ? t("knowledge.couldNotLoadDocuments") : query || status ? t("knowledge.noMatchingDocuments") : t("knowledge.noDocumentsYetAddSomeAnd") }}
      pagination={{ current: page, total: documents.data?.pagination.total ?? 0, pageSize: documents.data?.pagination.pageSize ?? 20, showSizeChanger: false,
        onChange: value => { setPage(value); setSelection([]); }, hideOnSinglePage: true }} columns={[
        { title: t("knowledge.documentTitle"), width: 240, render: (_, item) => <Button type="link" className="knowledge-name" onClick={() => onOpen(item.id)}>{item.title}</Button> },
        { title: t("knowledge.source2"), width: 90, render: (_, item) => ({ file: t("common.file"), text: t("knowledge.text"), url: t("knowledge.webpage") })[item.source] },
        { title: t("knowledge.processingStatus"), width: 180, render: (_, item) => <DocumentStatus document={item}/> },
        { title: t("knowledge.size"), width: 90, render: (_, item) => byteSize(item.size) },
        { title: t("knowledge.updated"), width: 125, render: (_, item) => <TableDateTime value={item.updatedAt}/> },
        { title: t("common.actions"), width: 160, fixed: "right", render: (_, item) => <Space size={8} wrap>
          <Button type="link" onClick={() => onOpen(item.id)}>{t("common.view")}</Button>
          {item.canRetry && permissions["knowledge.write"] && <Button type="link" disabled={!canWrite} onClick={() => onOperation({ operation: "retry", documents: [item] })}>{t("common.retry")}</Button>}
          {permissions["knowledge.write"] && <Button type="link" danger disabled={!canWrite || item.status === "deleting"} onClick={() => onOperation({ operation: "delete", documents: [item] })}>{t("common.delete")}</Button>}
        </Space> },
      ]}/>
  </Space>;
}

/** Keeps a batch confirmation open after partial failure so successful native writes are never repeated. */
export function DocumentOperationDialog({ api, resourceId, operation, onClose, onDeleted }: {
  api: BrowserApi; resourceId: string; operation: DocumentOperation; onClose: () => void; onDeleted: (ids: string[]) => void;
}) {
  const t = useT();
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
      get error() {
        if (succeeded) return undefined;
        return document?.error ?? (document ? t("knowledge.documentStillExistsUpstreamCheckBefore") : t("knowledge.documentMissingRefreshToCheck"));
      } }));
    if (succeeded && operation.operation === "delete") onDeleted([waiting.id]);
    void client.invalidateQueries({ queryKey: [knowledgePath, resourceId, "documents"] });
  }, [progress.data, waiting?.id]);
  const complete = started && items.every(item => item.state === "succeeded");
  const title = operation.operation === "delete" ? t("knowledge.deleteDocument") : t("knowledge.retryProcessing");
  return <Modal open title={t("knowledge.documentCount", { title, value: items.length })} onCancel={onClose} closable={!save.isPending}
    mask={{ closable: !save.isPending }} keyboard={!save.isPending} footer={<Space wrap>
      <Button onClick={onClose} disabled={save.isPending}>{complete ? t("common.done") : t("common.close")}</Button>
      {!complete && <Button disabled={!!waiting} danger={operation.operation === "delete"} type="primary" loading={save.isPending} onClick={() => save.mutate()}>
        {waiting ? t("knowledge.waitingForUpstreamProcessing") : started ? items.some(item => item.state === "queued") ? t("knowledge.submitRemainingItems") : t("common.retryFailedItemsOnly") : title}</Button>}
    </Space>}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {!started && <Alert showIcon type={operation.operation === "delete" ? "warning" : "info"} title={operation.operation === "delete" ? t("knowledge.deletionIsPermanent") : t("knowledge.reprocessWithCurrentUpstreamSettings")}
        description={operation.operation === "delete" ? t("knowledge.oldContentWillExpireSearchMay") : t("knowledge.onlyRetryableDocumentsWillBeSubmitted")}/>}
      {save.error && <Alert type="error" showIcon title={errorMessage(save.error)}/>}
      {progress.error && waiting && <Alert type="error" showIcon title={errorMessage(progress.error)} description={t("knowledge.awaitingVerificationOfTheUpstreamResult")}/>}
      <BatchResults items={items} successText={t("knowledge.completionVerified")}/>
      {waiting && <Typography.Text type="secondary">{t("knowledge.processingUpstreamVerificationRunsAutomaticallyContinue")}</Typography.Text>}
      {started && !complete && !save.isPending && !waiting && <Typography.Text type="warning">{t("knowledge.completedItemsWillBeSkippedContinue")}</Typography.Text>}
      {complete && <Alert type="success" title={operation.operation === "delete" ? t("knowledge.allDeletionsComplete") : t("knowledge.retryAcceptedCheckProgress")}/ >}
    </Space>
  </Modal>;
}
