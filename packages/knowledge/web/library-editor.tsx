import { newRequestId } from "@mothership/api/client";
import { Alert, Button, Form, Input, Select, Space, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usePermissions, WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeSource } from "../contracts";
import { ConfigurationSummary, type NativeAction } from "./presentation";
import { basicPatch, knowledgeName, knowledgePath, sourceUnavailableReason, type BasicValues } from "./view";

/** Associates a native library or creates an empty library with optional copied configuration. */
export function LibraryCreateDrawer({ api, mode, onClose, onSaved, onNative, nativeDisabled, serviceReady }: {
  api: BrowserApi; mode: "associate" | "create"; onClose: () => void; onSaved: (entry: KnowledgeEntry) => void;
  onNative: NativeAction; nativeDisabled: boolean; serviceReady: boolean;
}) {
  const permissions = usePermissions();
  const [form] = Form.useForm<BasicValues & { templateId?: string }>();
  const [requestId] = useState(() => newRequestId());
  const templateId = Form.useWatch("templateId", form);
  const catalog = useQuery({ queryKey: [knowledgePath, "catalog"], staleTime: 0,
    queryFn: () => api<KnowledgeSource[]>(`${knowledgePath}/catalog`) });
  const selected = catalog.data?.find(source => source.id === templateId);
  const save = useMutation({ mutationFn: async (values: BasicValues & { templateId?: string }) => {
    if (!serviceReady) throw new Error("知识库服务尚未就绪。输入已保留，恢复服务后可继续提交。");
    const current = catalog.data?.find(source => source.id === values.templateId);
    if ((mode === "associate" || values.templateId) && (!current || sourceUnavailableReason(current, mode))) throw new Error("所选知识库当前不可用，请刷新列表后重新选择。");
    return api<KnowledgeEntry>(mode === "create" ? knowledgePath : `${knowledgePath}/associate`, "POST", mode === "create"
      ? { name: values.name.trim(), description: values.description ?? "", templateId: values.templateId, requestId }
      : { knowledgeBaseId: values.templateId, requestId });
  }, onSuccess: onSaved });
  return <WorkDrawer open title={mode === "create" ? "新建知识库" : "关联已有知识库"} onClose={onClose}
    onSubmit={() => form.submit()} submitting={save.isPending} submitText={mode === "create" ? selected ? "复制配置并创建" : "创建知识库" : "建立关联"}
    submitButtonProps={{ disabled: !serviceReady || ((mode === "associate" || !!templateId) && (catalog.isError || catalog.isPending || !selected || !!sourceUnavailableReason(selected, mode))) }} size={720}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={values => save.mutate(values)}>
      {save.error && <Alert className="knowledge-section" type="error" showIcon title={save.error.message}
        description="输入已保留。重试会使用相同操作标识，核实上次结果，不会静默重复创建。"/>}
      {catalog.error && <Alert className="knowledge-section" type="error" showIcon title={catalog.error.message}
        action={<Button onClick={() => void catalog.refetch()}>重试读取</Button>}/>}
      {mode === "create" && <>
        <Form.Item label="知识库名称" name="name" rules={[{ required: true, whitespace: true, message: "请填写知识库名称" }, { max: 120 }]}><Input maxLength={120}/></Form.Item>
        <Form.Item label="用途说明" name="description" rules={[{ max: 2000 }]}><Input.TextArea rows={3} maxLength={2000}/></Form.Item>
      </>}
      <Form.Item label={mode === "create" ? "配置模版（可选）" : "WeKnora 知识库"} name="templateId" rules={[{ required: mode === "associate", message: "请选择知识库" }]}
        extra={mode === "create" ? "留空使用 WeKnora 默认配置；选择已有库时只复制配置。" : undefined}>
        <Select showSearch allowClear={mode === "create"} optionFilterProp="label" placeholder={mode === "create" ? "不选则使用默认配置" : "选择尚未关联的文档库"}
          loading={catalog.isPending} options={catalog.data?.map(source => {
            const reason = sourceUnavailableReason(source, mode);
            return { value: source.id, label: `${source.name}${reason ? " · " + reason : ""}`, disabled: !!reason };
          })}/>
      </Form.Item>
      {selected && <div className="knowledge-panel knowledge-section">
        <Typography.Text strong>{selected.name}</Typography.Text>
        <Typography.Paragraph type="secondary">{selected.documents ? `${selected.documents.total} 份现有资料` : "资料数量不可用"} · {selected.type}</Typography.Paragraph>
        <ConfigurationSummary configuration={selected.configuration}/>
      </div>}
      <Alert type="info" showIcon title={mode === "create" ? selected ? "只复制完整配置，创建空库" : "按默认配置创建空库" : "直接使用原库的资料与配置"}
        description={mode === "create" ? selected ? "不复制资料、使用授权或 Agent 引用。原库保持不变；以后修改配置模版不会回写新库。新库默认未启用、未授权。" : "处理配置采用 WeKnora 的默认值，可在高级配置中调整。新库默认未启用、未授权。"
          : "不会复制资料、改动高级配置或上游分享权限。建立平台关联后默认未启用、未授权。"}/>
      <Space wrap className="knowledge-section">
        <Button onClick={() => void catalog.refetch()} loading={catalog.isFetching}>刷新列表</Button>
        {permissions["knowledge.native"] && <Button disabled={nativeDisabled} onClick={() => onNative()}>去 WeKnora 创建 ↗</Button>}
      </Space>
    </Form>
  </WorkDrawer>;
}

/** Holds the reviewed snapshot while upstream refreshes, and only patches edited name/description fields. */
export function LibraryBasicDrawer({ api, entry: openedEntry, onClose, canWrite }: { api: BrowserApi; entry: KnowledgeEntry; onClose: () => void; canWrite: boolean }) {
  const [baseline] = useState(openedEntry);
  const [entry, setEntry] = useState(openedEntry);
  const [form] = Form.useForm<BasicValues>();
  const [reviewed, setReviewed] = useState(false);
  const client = useQueryClient();
  const reload = useMutation({ mutationFn: () => api<KnowledgeEntry>(`${knowledgePath}/${entry.id}`), onSuccess: fresh => {
    setEntry(fresh); setReviewed(true); save.reset();
  } });
  const save = useMutation({ mutationFn: async (values: BasicValues) => {
    if (!canWrite) throw new Error("上游当前不可写。输入已保留，恢复连接后可继续提交。");
    const patch = basicPatch(entry, values, entry.revision, baseline);
    if (patch.name === undefined && patch.description === undefined) return entry;
    return api<KnowledgeEntry>(`${knowledgePath}/${entry.id}`, "PATCH", patch);
  }, onSuccess: async () => { await client.invalidateQueries({ queryKey: [knowledgePath] }); onClose(); } });
  return <WorkDrawer open title={`编辑名称与说明 · ${knowledgeName(entry)}`} onClose={onClose} onSubmit={() => form.submit()}
    submitting={save.isPending || reload.isPending} submitButtonProps={{ disabled: !canWrite }}>
    <Form form={form} layout="vertical" initialValues={{ name: baseline.source?.name, description: baseline.source?.description ?? "" }}
      disabled={save.isPending || reload.isPending} onFinish={values => save.mutate(values)}>
      {save.error && <Alert className="knowledge-section" type="error" showIcon title={save.error.message}
        description="输入已保留。若修订已过期，可读取最新值，核对后再保存。"
        action={<Button onClick={() => reload.mutate()}>读取最新值</Button>}/>}
      {reload.error && <Alert className="knowledge-section" type="error" title={reload.error.message}/>}
      {reviewed && <Alert className="knowledge-section" type="warning" showIcon title="已读取最新修订，草稿仍保留"
        description={<><div>当前名称：{entry.source?.name ?? "不可用"}</div><div>当前说明：{entry.source?.description || "—"}</div><div>请核对你的输入，再保存需要覆盖的字段。</div></>}/>}
      <Form.Item label="知识库名称" name="name" rules={[{ required: true, whitespace: true, message: "请填写知识库名称" }, { max: 120 }]}><Input maxLength={120}/></Form.Item>
      <Form.Item label="用途说明" name="description" rules={[{ max: 2000 }]}><Input.TextArea rows={4} maxLength={2000}/></Form.Item>
      <Typography.Paragraph type="secondary">直接保存到 WeKnora，仅更新本次改动字段。Embedding、分块、OCR 等高级配置由原生后台维护。</Typography.Paragraph>
    </Form>
  </WorkDrawer>;
}
