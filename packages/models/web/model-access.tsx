import { OrganizationGrantDrawer, OrganizationScope, SystemResourceDrawer } from "@mothership/publications/web";
import { useState } from "react";
import { Alert, Button, Descriptions, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Typography } from "antd";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { usePermissions, TableDateTime, WorkDrawer } from "@mothership/ui";
import type { CreateGatewayModel, GatewayModel, GatewayModelConfig, ModelTestResult } from "../contracts";
import { canEnableCandidate, modelPrice, type GatewayPageProps, type ModelList, modelsPath } from "./gateway-view";

const protocolLabels = { openai: "OpenAI 兼容", anthropic: "Anthropic" };
const testLabels = { untested: "未验证", verified: "验证通过", failed: "验证失败" };
const checkLabels = { connection: "连接与鉴权", completion: "基础对话", stream: "流式响应", usage: "用量回传", tools: "工具调用", toolResult: "工具结果回传" };
const checkStates = {
  passed: { label: "通过", color: "success" }, failed: { label: "失败", color: "error" }, skipped: { label: "未执行", color: "default" },
};

type EditorValues = Pick<CreateGatewayModel, "name" | "alias" | "config" | "apiKey">;
type Decision = { action: "test" | "enable" | "disable" | "delete"; model: GatewayModel };

/** Mirrors the protocol endpoint when the administrator provides a base URL. */
function endpointPreview(value: string | undefined, protocol: GatewayModelConfig["protocol"] = "openai") {
  if (!value?.trim()) return;
  try {
    const base = new URL(value.trim());
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) return;
    let path = base.pathname.replace(/\/+$/, "");
    if (protocol === "anthropic") {
      if (!path.endsWith("/v1/messages")) path += path.endsWith("/v1") ? "/messages" : "/v1/messages";
    } else path = (path.replace(/\/chat\/completions$/, "") || "/v1") + "/chat/completions";
    base.pathname = path;
    return base.href;
  } catch { return; }
}

function CandidateTag({ model }: { model: GatewayModel }) {
  return <Tag color={model.testStatus === "failed" ? "error" : model.testStatus === "verified" ? "success" : "default"}>{testLabels[model.testStatus]}</Tag>;
}

function TestDetails({ result }: { result: ModelTestResult | null }) {
  if (!result) return <Typography.Text type="secondary">尚无测试结果。</Typography.Text>;
  return <ul className="gateway-checklist">{result.checks.map(({ id, status, message }) => <li key={id}>
    <Space size={8} wrap><strong>{checkLabels[id]}</strong><Tag color={checkStates[status].color}>{checkStates[status].label}</Tag></Space>
    {message && <span className="ms-cell-note">{message}</span>}
  </li>)}</ul>;
}

/** Creates or edits a model candidate without changing its active configuration. */
export function ModelEditor({ model, api, close }: GatewayPageProps & {
  model?: GatewayModel; close: () => void;
}) {
  const client = useQueryClient();
  const [form] = Form.useForm<EditorValues>();
  const baseURL = Form.useWatch(["config", "baseURL"], form) as string | undefined;
  const protocol = Form.useWatch(["config", "protocol"], form) as GatewayModelConfig["protocol"] | undefined;
  const endpoint = endpointPreview(baseURL, protocol);
  const save = useMutation({ mutationFn: async (values: EditorValues) => {
    const config = { ...values.config, model: values.config.model.trim(), baseURL: new URL(values.config.baseURL.trim()).href.replace(/\/$/, ""),
      cacheReadCostPerMillion: values.config.cacheReadCostPerMillion ?? undefined, cacheWriteCostPerMillion: values.config.cacheWriteCostPerMillion ?? undefined };
    const name = values.name.trim();
    const apiKey = values.apiKey?.trim();
    if (model) {
      const configChanged = (Object.keys(config) as (keyof GatewayModelConfig)[]).some((key) => config[key] !== model.config[key]);
      const update = { ...(name !== model.name && { name }), ...(configChanged && { config }), ...(apiKey && { apiKey }) };
      if (Object.keys(update).length) await api<GatewayModel>(`${modelsPath}/${model.id}`, "PATCH", update);
    } else {
      const create: CreateGatewayModel = { name, alias: values.alias.trim(), config, apiKey: apiKey ?? "" };
      await api<GatewayModel>(modelsPath, "POST", create);
    }
  }, onSuccess: close, onSettled: () => client.invalidateQueries({ queryKey: [modelsPath] }) });
  return <WorkDrawer open size={720} title={model ? "编辑模型配置" : "接入模型"} onClose={close} onSubmit={() => form.submit()}
    submitText={model ? "保存" : "保存为未验证"} submitting={save.isPending} closable={!save.isPending}
    cancelButtonProps={{ disabled: save.isPending }}>
    <Form form={form} layout="vertical" preserve={false} onFinish={(values) => save.mutate(values)} disabled={save.isPending}
      initialValues={{ name: model?.name, alias: model?.alias, config: model?.config ?? { protocol: "openai", contextWindow: 128000, supportsTools: false, supportsImages: false } }}>
      {save.error && <Alert type="error" showIcon title={save.error.message} className="ms-section-error"/>}
      {model?.enabled && <Alert type="info" title={`当前服务 v${model.activeRevision}。修改连接配置会保存为候选，验证并启用后才切换。`} className="ms-section-error"/>}
      <div className="gateway-form-grid">
        <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, message: "请输入模型展示名" }]}><Input maxLength={120}/></Form.Item>
      <Form.Item name="alias" label="网关标识" extra={model ? "创建后不可修改。使用新标识需重新接入模型。" : undefined}
        rules={[{ required: true, message: "请输入稳定的网关标识" }, { pattern: /^[A-Za-z0-9_.:/-]+$/, message: "只能使用字母、数字及 _ . : / -" }]}>
          <Input disabled={!!model} maxLength={150} autoComplete="off"/>
        </Form.Item>
      </div>
      <Form.Item name={["config", "protocol"]} label="上游协议" rules={[{ required: true }]}>
        <Select options={[{ value: "openai", label: "OpenAI 兼容 · Chat Completions" }, { value: "anthropic", label: "Anthropic · Messages" }]}/>
      </Form.Item>
      <Form.Item name={["config", "baseURL"]} label="API Base URL" extra={endpoint ? `请求地址：${endpoint}` : "填写上游服务的基础地址，例如 https://provider.example/v1。"}
        rules={[{ required: true }, { validator: (_, value: string) => !value || endpointPreview(value, protocol) ? Promise.resolve() : Promise.reject(new Error("请输入不含凭据、参数或片段的 HTTP(S) 地址")) }]}>
        <Input maxLength={2048} autoComplete="off"/>
      </Form.Item>
      <Form.Item name="apiKey" label="API Key" extra={model?.hasApiKey ? "已配置，留空保留现有密钥。" : undefined}
        rules={[{ required: !model?.hasApiKey, whitespace: true, message: "请输入上游 API Key" }]}>
        <Input.Password maxLength={4096} autoComplete="new-password"/>
      </Form.Item>
      <div className="gateway-form-grid">
        <Form.Item name={["config", "model"]} label="上游模型 ID" rules={[{ required: true, whitespace: true, message: "请输入上游模型 ID" }]}><Input maxLength={300}/></Form.Item>
        <Form.Item name={["config", "contextWindow"]} label="上下文长度（Tokens）" rules={[{ required: true, type: "integer", min: 1024, max: 2_000_000 }]}>
          <InputNumber min={1024} max={2_000_000} precision={0}/>
        </Form.Item>
        <Form.Item name={["config", "supportsTools"]} label="工具调用" valuePropName="checked"><Switch aria-label="工具调用"/></Form.Item>
        <Form.Item name={["config", "supportsImages"]} label="图片输入" valuePropName="checked"><Switch aria-label="图片输入"/></Form.Item>
      </div>
      <Typography.Paragraph type="secondary">单价单位：元 / 百万 Tokens。按填写数值计费，不做汇率换算。</Typography.Paragraph>
      <div className="gateway-form-grid">
        <Form.Item name={["config", "inputCostPerMillion"]} label="输入单价" rules={[{ required: true, type: "number", min: 0 }]}><InputNumber min={0}/></Form.Item>
        <Form.Item name={["config", "outputCostPerMillion"]} label="输出单价" rules={[{ required: true, type: "number", min: 0 }]}><InputNumber min={0}/></Form.Item>
        <Form.Item name={["config", "cacheReadCostPerMillion"]} label="缓存读取单价" rules={[{ type: "number", min: 0 }]}><InputNumber min={0}/></Form.Item>
        <Form.Item name={["config", "cacheWriteCostPerMillion"]} label="缓存写入单价" rules={[{ type: "number", min: 0 }]}><InputNumber min={0}/></Form.Item>
      </div>
    </Form>
  </WorkDrawer>;
}

/** Manage one system-wide definition per model; candidates and active revisions have distinct status. */
export function ModelAccess({ api, listing }: GatewayPageProps & { listing: UseQueryResult<ModelList, Error> }) {
  const permissions = usePermissions();
  const client = useQueryClient();
  const [editor, setEditor] = useState<GatewayModel>();
  // 冻结同一份查询结果，防止后台刷新把旧确认指向重装后的同名扩展。
  const [scope, setScope] = useState<{ model: GatewayModel; extensions: ModelList["extensions"] }>();
  const review = (model: GatewayModel) => setScope({ model, extensions: listing.data?.extensions ?? [] });
  const [detailsId, setDetailsId] = useState<string>();
  const [decision, setDecision] = useState<Decision>();
  const [protocol, setProtocol] = useState<GatewayModelConfig["protocol"]>();
  const models = listing.data?.models ?? [];
  const details = models.find(({ id }) => id === detailsId);
  const configured = listing.data?.configured === true;
  const change = useMutation({ mutationFn: async ({ action, model }: Decision): Promise<GatewayModel | ModelTestResult | { deleted: boolean }> => {
    const path = `${modelsPath}/${model.id}`;
    if (action === "test") return api<ModelTestResult>(`${path}/test`, "POST");
    if (action === "enable") return api<GatewayModel>(`${path}/enable`, "POST");
    if (action === "delete") return api<{ deleted: boolean }>(path, "DELETE");
    return api<GatewayModel>(path, "PATCH", { enabled: false });
  }, onSuccess: (_, { action, model }) => {
    setDecision(undefined);
    if (action === "test") setDetailsId(model.id);
    if (action === "delete" && detailsId === model.id) setDetailsId(undefined);
  }, onSettled: () => client.invalidateQueries({ queryKey: [modelsPath] }) });
  const ask = (action: Decision["action"], model: GatewayModel) => { change.reset(); setDecision({ action, model }); };
  const scopeLabel = (model: GatewayModel) => <>
    {(!model.extensionIds?.length || model.organizationIds === null || model.organizationIds.length > 0 || model.userIds?.length > 0) &&
      <OrganizationScope api={api} organizationIds={model.organizationIds} userIds={model.userIds}/>}
    {model.extensionIds?.map(id => {
      const item = listing.data?.extensions?.find(extension => extension.id === id);
      return <Tag key={id}>扩展 · {item ? item.key + (item.installed ? "" : "（历史授权）") : id}</Tag>;
    })}
  </>;
  const enableLabel = (model: GatewayModel) => !model.enabled ? "启用模型" : model.activeRevision !== model.revision ? "启用候选版本" : "重试启用";
  const decisionLabel = decision ? { test: "测试连接", enable: enableLabel(decision.model), disable: "停用模型", delete: "删除模型" }[decision.action] : "";
  return <div className="gateway-stack">
    <div className="gateway-toolbar">
      <Select allowClear aria-label="按上游协议筛选" className="gateway-select" placeholder="全部协议" value={protocol} onChange={setProtocol}
        options={[{ value: "openai", label: protocolLabels.openai }, { value: "anthropic", label: protocolLabels.anthropic }]}/>
    </div>
    {listing.error && <Alert type="error" showIcon title="加载模型失败" description={listing.error.message}
      action={<Button size="small" onClick={() => void listing.refetch()}>重试</Button>}/>}
    {listing.data && !configured && <Alert type="warning" showIcon title="平台模型网关未配置" description="请联系部署管理员确认网关配置。"/>}
    <Table<GatewayModel> rowKey="id" dataSource={protocol ? models.filter((model) => model.config.protocol === protocol) : models}
      loading={listing.isPending} locale={{ emptyText: listing.error ? "暂时无法加载" : "暂无匹配的模型" }} pagination={{ hideOnSinglePage: true }} scroll={{ x: 1000 }}
      columns={[
        { title: "模型", width: 180, render: (_, model) => <><Button type="link" onClick={() => setDetailsId(model.id)}>{model.name}</Button><span className="ms-cell-note">{model.alias}</span></> },
        { title: "上游协议 / 模型", width: 240, render: (_, model) => <>{protocolLabels[model.config.protocol]}<span className="ms-cell-note">{model.config.model}</span><span className="ms-cell-note">{model.config.baseURL}</span></> },
        { title: "版本与状态", width: 175, render: (_, model) => <>
          <Tag color={model.enabled && (!model.lastError || model.testStatus === "failed") ? "success" : "default"}>{model.enabled ? `活动版本 v${model.activeRevision}` : "未启用"}</Tag>
          <span className="ms-cell-note">候选 v{model.revision} <CandidateTag model={model}/></span>
          {model.lastError && model.testStatus !== "failed" && <Tag color="error">配置异常</Tag>}
        </> },
        { title: "最近测试", width: 110, render: (_, model) => <TableDateTime value={model.testedAt}/> },
        { title: "授权范围", width: 130, render: (_, model) => scopeLabel(model) },
        { title: "操作", width: 180, fixed: "right", render: (_, model) => <Space size={8} wrap>
          <Button type="link" onClick={() => setDetailsId(model.id)}>查看</Button>
          {permissions["model.update"] && <Button type="link" disabled={!configured} onClick={() => setEditor(model)}>编辑</Button>}
          {permissions["model.test"] && <Button type="link" disabled={!configured} onClick={() => ask("test", model)}>测试</Button>}
          {permissions["model.grant"] && <Button type="link" disabled={!configured} onClick={() => review(model)}>授权</Button>}
          {canEnableCandidate(model) && permissions["model.enable"] && <Button type="link" disabled={!configured || change.isPending} onClick={() => ask("enable", model)}>{model.enabled && model.activeRevision !== model.revision ? "切换" : enableLabel(model)}</Button>}
          {permissions["model.enable"] && <Button type="link" danger disabled={!model.enabled || change.isPending} onClick={() => ask("disable", model)}>停用</Button>}
          {permissions["model.delete"] && <Button type="link" danger disabled={change.isPending} onClick={() => ask("delete", model)}>删除</Button>}
        </Space> },
      ]}/>
    <Typography.Text type="secondary">测试结果只反映当时的连接和用量回传情况。模型历史用量在停用后保留。</Typography.Text>
    {editor && <ModelEditor model={editor} api={api} close={() => setEditor(undefined)}/>}
    <OrganizationGrantDrawer api={api} path={modelsPath} entry={scope?.model} open={!!scope} onClose={() => setScope(undefined)}
      extensions={scope?.extensions.filter(item => item.installed || scope.model.extensionIds?.includes(item.id))}
      onSave={(entry, organizationIds, userIds, extensionIds) => {
        const original = entry.extensionIds ?? [];
        const changed = extensionIds.length !== original.length || extensionIds.some(id => !original.includes(id));
        if (!changed) return api<GatewayModel>(`${modelsPath}/${entry.id}/organizations`, "PATCH", {
          organizationIds, userIds, grantRevision: entry.grantRevision,
        });
        const revisions = new Map(scope!.extensions.map(item => [item.id, item.installationRevision]));
        if (extensionIds.some(id => !revisions.has(id))) throw new Error("扩展信息已变更，请关闭后重新打开授权页面。");
        return api<GatewayModel>(`${modelsPath}/${entry.id}/organizations`, "PATCH", { organizationIds, userIds, extensionIds,
          extensionRevisions: Object.fromEntries(extensionIds.map(id => [id, revisions.get(id)])), grantRevision: entry.grantRevision });
      }}
      onSaved={() => client.invalidateQueries({ queryKey: [modelsPath] })}/>
    {details && <SystemResourceDrawer open={!editor && !scope} title={details.name} subtitle={details.alias} onClose={() => setDetailsId(undefined)}
      status={<Tag color={details.enabled ? "success" : "default"}>{details.enabled ? "已启用" : "未启用"}</Tag>}
      actions={<Space wrap>{permissions["model.update"] && <Button disabled={!configured} onClick={() => setEditor(details)}>编辑配置</Button>}{permissions["model.grant"] && <Button disabled={!configured} onClick={() => review(details)}>授权</Button>}</Space>}>
      <div className="gateway-stack">
        <Descriptions column={1} size="small" items={[
          { key: "alias", label: "网关标识", children: details.alias },
          { key: "active", label: "服务版本", children: details.enabled ? `v${details.activeRevision}` : "未启用" },
          { key: "id", label: "模型 ID", children: <Typography.Text copyable>{details.id}</Typography.Text> },
          { key: "candidate", label: "候选版本", children: <Space size={8} wrap>v{details.revision} <CandidateTag model={details}/></Space> },
          { key: "scope", label: "授权范围", children: <Space size={8} wrap>{scopeLabel(details)}
            {permissions["model.grant"] && <Button type="link" disabled={!configured} onClick={() => review(details)}>修改授权</Button>}</Space> },
          { key: "price", label: "候选输入 / 输出单价", children: `${modelPrice(details.config.inputCostPerMillion)} / ${modelPrice(details.config.outputCostPerMillion)}（每百万 Tokens）` },
        ]}/>
        <Typography.Title level={5} className="ms-subheading">最近测试结果</Typography.Title>
        {details.testedAt && <Typography.Text type="secondary">{new Date(details.testedAt).toLocaleString("zh-CN")}</Typography.Text>}
        {details.lastError && <Alert type="error" showIcon title={details.lastError}/>}
        <TestDetails result={details.testResult}/>
      </div>
    </SystemResourceDrawer>}
    {decision && <Modal open title={`${decisionLabel} · ${decision.model.name}`} okText={decisionLabel}
      okButtonProps={{ danger: decision.action === "disable" || decision.action === "delete" }} confirmLoading={change.isPending} closable={!change.isPending}
      cancelButtonProps={{ disabled: change.isPending }} mask={{ closable: false }} onCancel={() => { if (!change.isPending) setDecision(undefined); }} onOk={() => change.mutate(decision)}>
      <div className="gateway-stack">
        <Typography.Text>{decision.action === "test" ? `测试候选 v${decision.model.revision}，使用系统账号向上游发送少量请求，不占用个人配额。测试仍会产生供应商费用。` :
          decision.action === "disable" ? "停用后，获授权的工作台和 Agent 将不能继续调用此模型。正在进行的请求可能中断，历史用量仍保留。" :
          decision.action === "delete" ? "删除会立即停用此模型，工作台和 Agent 将无法继续调用。该操作无法恢复，历史用量仍保留；重新使用需要重新接入模型。" :
            `启用已验证的 v${decision.model.revision} 后，获授权的工作台可使用该版本。`}</Typography.Text>
        {change.error && <Alert type="error" showIcon title={change.error.message}/>}
      </div>
    </Modal>}
  </div>;
}
