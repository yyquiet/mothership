import { newRequestId } from "@mothership/api/client";
import { Alert, Button, Collapse, Form, Input, Segmented, Space, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeDocument, KnowledgeEntry, KnowledgeTextDraft } from "../contracts";
import { BatchResults } from "./presentation";
import { byteSize, editableText, knowledgeName, knowledgePath, runBatch, textUpdate, type BatchItem } from "./view";

type TextValues = { title: string; content: string; url: string };
export type DocumentEditTarget = KnowledgeTextDraft;

/** Adds native documents or replaces/edits one item while preserving failed files for a targeted retry. */
export function DocumentEditor({ api, entry, replace, editText, onClose, canWrite }: {
  api: BrowserApi; entry: KnowledgeEntry; replace?: KnowledgeDocument; editText?: DocumentEditTarget; onClose: () => void; canWrite: boolean;
}) {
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
    if (!canWrite) throw new Error("上游当前不可写。输入已保留，请恢复服务后重试。");
    if (mode === "file") {
      if (!files.length) throw new Error("请先选择文件");
      const results = await runBatch(files, async item => {
        const data = new FormData();
        data.append("file", item.value);
        data.append("requestId", item.requestId);
        await api(replace ? `${base}/${replace.id}/replace` : `${base}/files`, "POST", data);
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
  return <WorkDrawer open size={720} title={replace ? `替换资料 · ${replace.title}` : editText ? `编辑文本 · ${editText.document.title}` : `添加资料 · ${knowledgeName(entry)}`}
    onClose={onClose} dirty={dirty} submitting={save.isPending || reloadText.isPending} footer={(close) => <Space wrap>
      <Button disabled={save.isPending || reloadText.isPending} onClick={close}>{completed ? "完成" : "取消"}</Button>
      {!completed && <Button type="primary" loading={save.isPending} disabled={!canWrite || textConflict || !!latestText || mode === "file" && !files.length}
        onClick={() => save.mutate()}>{hasResults ? "仅重试失败项" : replace ? "确认替换" : editText ? "保存并重新处理" : "开始处理"}</Button>}
    </Space>}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {save.error && !("errorFields" in save.error) && <Alert type="error" showIcon title={save.error.message}
        description={textConflict ? "草稿已保留，不能直接覆盖较新的原文。请读取最新原文并核对后再提交。" : "输入已保留，重试沿用原操作标识。"}
        action={editText ? <Button loading={reloadText.isPending} onClick={() => reloadText.mutate()}>读取最新原文</Button> : undefined}/>}
      {textConflict && !save.error && <Alert type="warning" showIcon title="原文版本已变化，草稿仍保留"
        description="请读取最新原文并核对；继续修改草稿不会跳过版本检查。" action={<Button loading={reloadText.isPending} onClick={() => reloadText.mutate()}>读取最新原文</Button>}/>}
      {reloadText.error && <Alert type="error" showIcon title={reloadText.error.message} action={<Button onClick={() => reloadText.mutate()}>重试读取</Button>}/>}
      {latestText && <>
        <Alert type="warning" showIcon title="最新原文已读取，当前草稿保留" description="先核对下方最新标题与完整原文，再确认使用该版本作为本次覆盖的基线。"/>
        <Collapse items={[{ key: "current", label: `查看最新原文 · ${latestText.document.title}`, children: <pre className="knowledge-content">{latestText.content}</pre> }]}/>
        <Button onClick={() => { setTextBaseline(latestText); setLatestText(undefined); setNeedsTextReview(false); setRequestId(newRequestId()); save.reset(); }}>已核对，采用此版本继续编辑</Button>
      </>}
      {!canWrite && <Alert showIcon type="warning" title="当前无法写入上游" description="输入和已选择文件仍保留。恢复连接后再提交。"/>}
      {completed && <Alert type="success" showIcon title="资料已接收，等待处理结果" description="上传接收不等于索引就绪。请返回资料列表观察真实处理状态。"/>}
      {!replace && !editText && <Segmented disabled={save.isPending || hasResults || completed} value={mode} onChange={value => { setMode(value as typeof mode); save.reset(); }}
        options={[{ value: "file", label: "上传文件" }, { value: "text", label: "编写文本" }, { value: "url", label: "导入网页" }]}/>}
      {mode === "file" ? <>
        {!completed && <div>
          <label htmlFor="knowledge-files"><Typography.Text strong>{replace ? "选择新文件" : "选择文件"}</Typography.Text></label>
          <input id="knowledge-files" className="knowledge-file-input" type="file" multiple={!replace} disabled={save.isPending || hasResults}
            accept=".pdf,.docx,.txt,.md" onChange={event => {
              setFiles(Array.from(event.target.files ?? []).map(file => ({ id: newRequestId(), label: `${file.name} · ${byteSize(file.size)}`,
                value: file, requestId: newRequestId(), state: "queued" })));
              save.reset();
            }}/>
        </div>}
        <Typography.Text type="secondary">支持 PDF、DOCX、TXT、Markdown。扫描件需先在 WeKnora 配置文字识别；更多格式可在原生后台导入。同名文件按新资料添加，需要替换时从资料详情操作。</Typography.Text>
        <BatchResults items={files}/>
        {hasResults && files.some(item => item.state === "failed") && <Typography.Text type="warning">已接收项不会重复提交。失败项的文件和操作标识保留，可继续重试。</Typography.Text>}
      </> : <Form form={form} layout="vertical" disabled={save.isPending || completed}
        initialValues={editText ? { title: editText.document.title, content: editText.content } : undefined}
        onValuesChange={() => { setFormDirty(true); save.reset(); }}>
        {mode === "text" ? <>
          <Form.Item label="资料标题" name="title" rules={[{ required: true, whitespace: true, message: "请填写标题" }, { max: 200 }]}><Input maxLength={200}/></Form.Item>
          <Form.Item label="正文" name="content" rules={[{ required: true, whitespace: true, message: "请填写正文" }]}><Input.TextArea rows={12} placeholder="支持 Markdown"/></Form.Item>
        </> : <Form.Item label="网页地址" name="url" extra="导入单个网页的可读正文；需要登录或无法解析时会显示真实失败原因。"
          rules={[{ required: true, message: "请填写网页地址" }, { type: "url", message: "请填写完整的 http 或 https 地址" },
            { validator: (_, value) => !value || /^https?:\/\//i.test(value) ? Promise.resolve() : Promise.reject(new Error("只支持 http 或 https 地址")) }]}><Input placeholder="https://example.com/guide"/></Form.Item>}
      </Form>}
      {(replace || editText) && <Alert type="warning" showIcon title="重新处理期间暂时停止整库检索"
        description="完成处理并核实资料状态后恢复。失败时请查看资料状态与操作记录，并按提示恢复或重试。"/>}
      <Typography.Text type="secondary">资料内容和处理配置由 WeKnora 保存。就绪后才可参与检索。</Typography.Text>
    </Space>
  </WorkDrawer>;
}
