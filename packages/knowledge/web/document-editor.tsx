import { MessageError, translatedText, useT } from "@mothership/ui/i18n";
import { newRequestId } from "@mothership/api/client";
import { Alert, Button, Collapse, Form, Input, Segmented, Space, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FailureText, FileButton, WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeDocument, KnowledgeEntry, KnowledgeTextDraft } from "../contracts";
import { BatchResults } from "./presentation";
import { byteSize, editableText, knowledgeName, knowledgePath, runBatch, textUpdate, type BatchItem } from "./view";

type TextValues = { title: string; content: string; url: string };
export type DocumentEditTarget = KnowledgeTextDraft;

/** Adds native documents or replaces/edits one item while preserving failed files for a targeted retry. */
export function DocumentEditor({ api, entry, replace, editText, onClose, canWrite }: {
  api: BrowserApi; entry: KnowledgeEntry; replace?: KnowledgeDocument; editText?: DocumentEditTarget; onClose: () => void; canWrite: boolean;
}) {
  const t = useT();
  const client = useQueryClient();
  const [form] = Form.useForm<TextValues>();
  const [mode, setMode] = useState<"file" | "text" | "url">(editText ? "text" : "file");
  const [files, setFiles] = useState<BatchItem<File>[]>([]);
  const [formDirty, setFormDirty] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [requestId, setRequestId] = useState(() => newRequestId());
  const [textBaseline, setTextBaseline] = useState(editText);
  const [latestText, setLatestText] = useState<KnowledgeTextDraft>();
  const [needsTextReview, setNeedsTextReview] = useState(false);
  const base = `${knowledgePath}/${entry.id}/documents`;
  const save = useMutation({ mutationFn: async () => {
    if (!canWrite) throw new MessageError("knowledge.upstreamWritesUnavailableYourInputIs");
    if (mode === "file") {
      if (!files.length) throw new MessageError("knowledge.chooseAFileFirst");
      const results = await runBatch(files, async item => {
        const data = new FormData();
        data.append("file", item.value);
        data.append("requestId", item.requestId);
        return api.receipt(replace ? `${base}/${replace.id}/replace` : `${base}/files`, "POST", data);
      }, setFiles);
      setCompleted(results.every(item => item.state === "succeeded"));
    } else {
      const values = await form.validateFields(mode === "text" ? ["title", "content"] : ["url"]);
      if (mode === "text") await api<KnowledgeDocument>(editText ? `${base}/${editText.document.id}/text` : `${base}/text`, editText ? "PATCH" : "POST",
        editText ? textUpdate(values, requestId, textBaseline!.stamp) : { title: values.title.trim(), content: values.content, requestId });
      else await api<KnowledgeDocument>(`${base}/url`, "POST", { url: values.url.trim(), requestId });
      setCompleted(true);
      setFormDirty(false);
    }
    await client.invalidateQueries({ queryKey: [knowledgePath] });
  }, onError: error => {
    if ((error as { code?: string }).code === "STALE_TEXT") setNeedsTextReview(true);
    void client.invalidateQueries({ queryKey: [knowledgePath] });
  } });
  const reloadText = useMutation({ mutationFn: () => editableText(api, entry.id, editText!.document.id), onSuccess: setLatestText });
  const textConflict = !!editText && needsTextReview;
  const dirty = !completed && (formDirty || files.some(item => item.state !== "succeeded"));
  const hasResults = files.some(item => item.state === "failed" || item.state === "succeeded");
  return <WorkDrawer open size={720} title={replace ? t("knowledge.replaceDocument", { title: replace.title }) : editText ? t("knowledge.editText", { title: editText.document.title }) : t("knowledge.addDocuments", { value: knowledgeName(entry) })}
    onClose={onClose} dirty={dirty} submitting={save.isPending || reloadText.isPending} footer={(close) => <Space wrap>
      <Button disabled={save.isPending || reloadText.isPending} onClick={close}>{completed ? t("common.done") : t("common.cancel")}</Button>
      {!completed && <Button type="primary" loading={save.isPending} disabled={!canWrite || textConflict || !!latestText || mode === "file" && !files.length}
        onClick={() => save.mutate()}>{hasResults ? t("common.retryFailedItemsOnly") : replace ? t("knowledge.confirmReplacement") : editText ? t("knowledge.saveAndReprocess") : t("knowledge.startProcessing")}</Button>}
    </Space>}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {save.error && !("errorFields" in save.error) && <Alert type="error" showIcon title={<FailureText failure={save.error}/>}
        description={textConflict ? t("knowledge.draftKeptLoadAndReviewThe") : t("knowledge.inputKeptRetriesReuseTheOperation")}
        action={editText ? <Button loading={reloadText.isPending} onClick={() => reloadText.mutate()}>{t("knowledge.loadLatestSource")}</Button> : undefined}/>}
      {textConflict && !save.error && <Alert type="warning" showIcon title={t("knowledge.sourceChangedDraftKept")}
        description={t("knowledge.reviewTheLatestSourceFurtherEdits")} action={<Button loading={reloadText.isPending} onClick={() => reloadText.mutate()}>{t("knowledge.loadLatestSource")}</Button>}/>}
      {reloadText.error && <Alert type="error" showIcon title={<FailureText failure={reloadText.error}/>} action={<Button onClick={() => reloadText.mutate()}>{t("knowledge.retryLoading")}</Button>}/>}
      {latestText && <>
        <Alert type="warning" showIcon title={t("knowledge.latestSourceLoadedDraftKept")} description={t("knowledge.reviewTheTitleAndFullText")}/>
        <Collapse items={[{ key: "current", label: t("knowledge.viewLatestSource", { title: latestText.document.title }), children: <pre className="knowledge-content">{latestText.content}</pre> }]}/>
        <Button onClick={() => { setTextBaseline(latestText); setLatestText(undefined); setNeedsTextReview(false); setRequestId(newRequestId()); save.reset(); }}>{t("knowledge.reviewedContinueFromThisVersion")}</Button>
      </>}
      {!canWrite && <Alert showIcon type="warning" title={t("knowledge.upstreamWritesUnavailable")} description={t("knowledge.inputAndFileSelectionsKeptSubmit")}/>}
      {completed && <Alert type="success" showIcon title={t("knowledge.documentsReceivedAwaitingProcessing")} description={t("knowledge.checkTheDocumentListForIndexing")}/>}
      {!replace && !editText && <Segmented disabled={save.isPending || hasResults || completed} value={mode} onChange={value => { setMode(value as typeof mode); save.reset(); }}
        options={[{ value: "file", label: t("knowledge.uploadFiles") }, { value: "text", label: t("knowledge.writeText") }, { value: "url", label: t("knowledge.importWebpage") }]}/>}
      {mode === "file" ? <>
        {!completed && <FileButton id="knowledge-files" label={replace ? t("knowledge.chooseNewFile") : t("knowledge.chooseFiles")}
          multiple={!replace} disabled={save.isPending || hasResults} accept=".pdf,.docx,.txt,.md" onSelect={selected => {
            setFiles(selected.map(file => ({ id: newRequestId(), label: `${file.name} · ${byteSize(file.size)}`,
              value: file, requestId: newRequestId(), state: "queued" })));
            save.reset();
          }}/>}
        <Typography.Text type="secondary">{t("knowledge.supportsPdfDocxTxtAndMarkdown")}</Typography.Text>
        <BatchResults items={files}/>
        {hasResults && files.some(item => item.state === "failed") && <Typography.Text type="warning">{t("knowledge.receivedItemsAreSkippedOnRetry")}</Typography.Text>}
      </> : <Form form={form} layout="vertical" disabled={save.isPending || completed}
        initialValues={editText ? { title: editText.document.title, content: editText.content } : undefined}
        onValuesChange={() => { setFormDirty(true); save.reset(); }}>
        {mode === "text" ? <>
          <Form.Item label={t("knowledge.documentTitle")} name="title" rules={[{ required: true, whitespace: true, message: translatedText("knowledge.enterATitle") }, { max: 200, message: translatedText("common.maxLength", { max: 200 }) }]}><Input maxLength={200}/></Form.Item>
          <Form.Item label={t("knowledge.body")} name="content" rules={[{ required: true, whitespace: true, message: translatedText("knowledge.enterContent") }]}><Input.TextArea rows={12} placeholder={t("knowledge.markdownSupported")}/></Form.Item>
        </> : <Form.Item label={t("knowledge.webAddress")} name="url" extra={t("knowledge.importReadableTextFromOnePage")}
          rules={[{ required: true, message: translatedText("knowledge.enterAWebAddress") }, { type: "url", message: translatedText("knowledge.enterAFullHttpOrHttps") },
            { validator: (_, value) => !value || /^https?:\/\//i.test(value) ? Promise.resolve() : Promise.reject(translatedText("knowledge.onlyHttpAndHttpsAreSupported")) }]}><Input placeholder="https://example.com/guide"/></Form.Item>}
      </Form>}
      {(replace || editText) && <Alert type="warning" showIcon title={t("knowledge.searchPausedForTheWholeLibrary")}
        description={t("knowledge.searchResumesAfterProcessingAndVerification")}/>}
      <Typography.Text type="secondary">{t("knowledge.weknoraStoresDocumentsAndProcessingSettings")}</Typography.Text>
    </Space>
  </WorkDrawer>;
}
