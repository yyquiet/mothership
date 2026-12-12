import { Alert, Button, Descriptions, Space, Spin, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePermissions, WorkDrawer, type BrowserApi } from "@mothership/ui";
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
  return <WorkDrawer open title={document ? `资料详情 · ${document.title}` : "资料详情"} onClose={onClose} size={900} footer={null} submitting={edit.isPending}>
    {preview.isPending ? <Spin/> : preview.error ? <Alert type="error" showIcon title={preview.error.message}
      description="资料或历史引用可能已删除、正在重新处理或不再可读。" action={<Space wrap><Button onClick={() => void preview.refetch()}>重新读取</Button>
        {referenceId && <Button onClick={onShowCurrent}>查看资料当前状态</Button>}</Space>}/>
      : document && <Space orientation="vertical" size={20} className="ms-full-width">
        {referenceId && <Alert type="info" showIcon title="已核验此命中的引用片段" action={<Button onClick={onShowCurrent}>查看完整当前资料</Button>}/>}
        <Descriptions size="small" column={1} items={[
          { key: "status", label: "处理状态", children: <DocumentStatus document={document}/> },
          { key: "source", label: "资料来源", children: { file: "上传文件", text: "编写文本", url: "网页导入" }[document.source] },
          { key: "size", label: "大小", children: byteSize(document.size) },
          { key: "updated", label: "更新时间", children: document.updatedAt ? new Date(document.updatedAt).toLocaleString() : "—" },
        ]}/>
        {permissions["knowledge.write"] && <Space size={8} wrap>
          <Button disabled={!canWrite || document.status === "deleting" || document.status === "processing"} onClick={() => onReplace(document)}>替换资料</Button>
          {document.source === "text" && <Button loading={edit.isPending} disabled={!canWrite || !!referenceId || preview.isFetching || document.status === "deleting" || document.status === "processing"}
            onClick={() => edit.mutate()}>编辑文本</Button>}
          {document.canRetry && <Button disabled={!canWrite} onClick={() => onRetry(document)}>重试处理</Button>}
          <Button danger disabled={!canWrite || document.status === "deleting"} onClick={() => onDelete(document)}>删除资料</Button>
        </Space>}
        {edit.error && <Alert type="error" showIcon title="读取可编辑原文失败" description={edit.error.message}
          action={<Button onClick={() => edit.mutate()}>重试读取原文</Button>}/>}
        <div><Typography.Title level={5}>解析正文</Typography.Title>
          {content ? <pre className="knowledge-content">{content}</pre> : <Typography.Text type="secondary">{document.status === "ready" ? "此资料未返回可显示的正文。" : "资料尚未就绪，暂不显示解析正文。"}</Typography.Text>}
        </div>
        {more.error && <Alert type="error" title={more.error.message} description="已读取内容保留，可重试读取下一页。"/>}
        {cursor && <Button disabled={preview.isFetching} loading={more.isPending} onClick={() => more.mutate()}>加载更多正文</Button>}
      </Space>}
  </WorkDrawer>;
}
