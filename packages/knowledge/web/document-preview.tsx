import { currentLanguage, useT } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Space, Spin, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { FailureText, usePermissions, WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeDocument, KnowledgeDocumentPreview } from "../contracts";
import { DocumentStatus } from "./presentation";
import { byteSize, editableText, knowledgePath } from "./view";
import type { DocumentEditTarget } from "./document-editor";

/** Reads the current authorized source page by page, never through an unprotected upstream URL. */
export function DocumentPreview({ api, resourceId, documentId, referenceId, onShowCurrent, onClose, canWrite, onReplace, onEdit, onDelete, onRetry }: {
  api: BrowserApi; resourceId: string; documentId: string; referenceId?: string; onShowCurrent: () => void; onClose: () => void; canWrite: boolean;
  onReplace: (document: KnowledgeDocument) => void; onEdit: (target: DocumentEditTarget) => void;
  onDelete: (document: KnowledgeDocument) => void; onRetry: (document: KnowledgeDocument) => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const base = `${knowledgePath}/${resourceId}/documents/${documentId}`;
  const path = base + (referenceId ? `?${new URLSearchParams({ referenceId })}` : "");
  const preview = useQuery({ queryKey: [knowledgePath, resourceId, "preview", documentId, referenceId], staleTime: 0,
    queryFn: () => api<KnowledgeDocumentPreview>(path) });
  const [pages, setPages] = useState<KnowledgeDocumentPreview[]>([]);
  useEffect(() => { if (preview.data) setPages([preview.data]); }, [preview.data, preview.dataUpdatedAt]);
  const currentPages = pages.length ? pages : preview.data ? [preview.data] : [];
  const cursor = currentPages.at(-1)?.nextCursor;
  const more = useMutation({ mutationFn: () => api<KnowledgeDocumentPreview>(`${base}?${new URLSearchParams({ cursor: cursor ?? "", ...(referenceId ? { referenceId } : {}) })}`),
    onSuccess: page => setPages(previous => [...previous, page]) });
  const edit = useMutation({ mutationFn: () => editableText(api, resourceId, documentId), onSuccess: onEdit });
  const document = preview.data?.document;
  const content = currentPages.map(page => page.content).join("\n");
  return <WorkDrawer open title={document ? t("knowledge.documentDetails", { title: document.title }) : t("knowledge.documentDetails2")} onClose={onClose} size={900} footer={null} submitting={edit.isPending}>
    {preview.isPending ? <Spin/> : preview.error ? <Alert type="error" showIcon title={<FailureText failure={preview.error}/>}
      description={t("knowledge.thisDocumentOrReferenceMayHave")} action={<Space wrap><Button onClick={() => void preview.refetch()}>{t("knowledge.reload")}</Button>
        {referenceId && <Button onClick={onShowCurrent}>{t("knowledge.viewCurrentDocumentStatus")}</Button>}</Space>}/>
      : document && <Space orientation="vertical" size={20} className="ms-full-width">
        {referenceId && <Alert type="info" showIcon title={t("knowledge.matchedExcerptVerified")} action={<Button onClick={onShowCurrent}>{t("knowledge.viewFullCurrentDocument")}</Button>}/>}
        <Descriptions size="small" column={1} items={[
          { key: "status", label: t("knowledge.processingStatus"), children: <DocumentStatus document={document}/> },
          { key: "source", label: t("knowledge.source"), children: { file: t("knowledge.uploadFiles"), text: t("knowledge.writeText"), url: t("knowledge.importedWebpage") }[document.source] },
          { key: "size", label: t("knowledge.size"), children: byteSize(document.size) },
          { key: "updated", label: t("knowledge.updated"), children: document.updatedAt ? new Date(document.updatedAt).toLocaleString(currentLanguage()) : "—" },
        ]}/>
        {permissions["knowledge.write"] && <Space size={8} wrap>
          <Button disabled={!canWrite || document.status === "deleting" || document.status === "processing"} onClick={() => onReplace(document)}>{t("knowledge.replaceDocument2")}</Button>
          {document.source === "text" && <Button loading={edit.isPending} disabled={!canWrite || !!referenceId || preview.isFetching || document.status === "deleting" || document.status === "processing"}
            onClick={() => edit.mutate()}>{t("knowledge.editText2")}</Button>}
          {document.canRetry && <Button disabled={!canWrite} onClick={() => onRetry(document)}>{t("knowledge.retryProcessing")}</Button>}
          <Button danger disabled={!canWrite || document.status === "deleting"} onClick={() => onDelete(document)}>{t("knowledge.deleteDocument")}</Button>
        </Space>}
        {edit.error && <Alert type="error" showIcon title={t("knowledge.couldNotLoadEditableSource")} description={<FailureText failure={edit.error}/>}
          action={<Button onClick={() => edit.mutate()}>{t("knowledge.retryLoadingSource")}</Button>}/>}
        <div><Typography.Title level={5}>{t("knowledge.parsedText")}</Typography.Title>
          {content ? <pre className="knowledge-content">{content}</pre> : <Typography.Text type="secondary">{document.status === "ready" ? t("knowledge.noTextAvailableForDisplay") : t("knowledge.parsedTextWillAppearWhenReady")}</Typography.Text>}
        </div>
        {more.error && <Alert type="error" title={<FailureText failure={more.error}/>} description={t("knowledge.loadedContentKeptRetryTheNext")}/>}
        {cursor && <Button disabled={preview.isFetching} loading={more.isPending} onClick={() => more.mutate()}>{t("knowledge.loadMoreText")}</Button>}
      </Space>}
  </WorkDrawer>;
}
