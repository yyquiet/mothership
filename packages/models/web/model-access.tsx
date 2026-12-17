import { MessageError, currentLanguage, translate, translatedText, useT } from "@mothership/ui/i18n";
import { OrganizationGrantDrawer, OrganizationScope, SystemResourceDrawer } from "@mothership/publications/web";
import { useEffect, useState } from "react";
import { Alert, Button, Descriptions, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Typography } from "antd";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { FailureText, usePermissions, TableDateTime, WorkDrawer } from "@mothership/ui";
import type { CreateGatewayModel, GatewayModel, GatewayModelConfig, ModelTestResult } from "../contracts";
import { testRequestId, type TestReceipt, canEnableCandidate, modelPrice, type GatewayPageProps, type ModelList, modelsPath } from "./gateway-view";

const protocolLabels = { get openai() { return translate("models.openaiCompatible"); }, anthropic: "Anthropic" };
const testLabels = {
  get untested() { return translate("models.unverified"); },
  get verified() { return translate("models.verified"); },
  get failed() { return translate("models.verificationFailed"); }
};
const checkLabels = {
  get connection() { return translate("models.connectionAndAuthentication"); },
  get completion() { return translate("models.basicChat"); },
  get stream() { return translate("models.streaming"); },
  get usage() { return translate("models.usageReporting"); },
  get tools() { return translate("models.toolCalls"); },
  get toolResult() { return translate("models.toolResults"); }
};
const checkStates = {
  passed: { get label() { return translate("common.passed"); }, color: "success" }, failed: { get label() { return translate("common.failed"); }, color: "error" }, skipped: { get label() { return translate("models.notRun"); }, color: "default" },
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

function TestDetails({ model, requestId }: { model: GatewayModel; requestId?: string }) {
  const t = useT();
  const result = model.testResult;
  const first = result?.checks.find(check => check.status === "failed");
  const failure = ({ code, message, details }: ModelTestResult["checks"][number]) => ({ code, message, details, requestId });
  return <>
    {model.lastError && model.lastError !== first?.message && <Alert type="error" showIcon
      title={<FailureText failure={{ code: "MODEL_CONFIGURATION_FAILED", message: model.lastError }}/>}/>}
    {first && <Alert type="error" showIcon title={checkLabels[first.id]} description={<FailureText failure={failure(first)}/>}/>}
    {result?.cleanupFailure && <Alert type="warning" showIcon
      title={<FailureText failure={{ ...result.cleanupFailure, requestId }}/>}/>}
    {!result ? <Typography.Text type="secondary">{t("models.noTestResultsYet")}</Typography.Text> :
      <ul className="gateway-checklist">{result.checks.map(check => <li key={check.id}>
        <Space size={8} wrap><strong>{checkLabels[check.id]}</strong>
          <Tag color={checkStates[check.status].color}>{checkStates[check.status].label}</Tag></Space>
        {check.status === "failed" && check !== first && <div className="ms-cell-note"><FailureText failure={failure(check)}/></div>}
      </li>)}</ul>}
  </>;
}

/** Creates or edits a model candidate without changing its active configuration. */
export function ModelEditor({ model, api, close }: GatewayPageProps & {
  model?: GatewayModel; close: () => void;
}) {
  const t = useT();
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
  return <WorkDrawer open size={720} title={model ? t("models.editModelSettings") : t("models.connectModel")} onClose={close} onSubmit={() => form.submit()}
    submitText={model ? t("common.save") : t("models.saveAsUnverified")} submitting={save.isPending} closable={!save.isPending}
    cancelButtonProps={{ disabled: save.isPending }}>
    <Form form={form} layout="vertical" preserve={false} onFinish={(values) => save.mutate(values)} disabled={save.isPending}
      initialValues={{ name: model?.name, alias: model?.alias, config: model?.config ?? { protocol: "openai", contextWindow: 128000, supportsTools: false, supportsImages: false } }}>
      {save.error && <Alert type="error" showIcon title={<FailureText failure={save.error}/>} className="ms-section-error"/>}
      {model?.enabled && <Alert type="info" title={t("models.servingVConnectionChangesAreSaved", { activeRevision: model.activeRevision })} className="ms-section-error"/>}
      <div className="gateway-form-grid">
        <Form.Item name="name" label={t("common.name")} rules={[{ required: true, whitespace: true, message: translatedText("models.enterAModelDisplayName") }]}><Input maxLength={120}/></Form.Item>
      <Form.Item name="alias" label={t("models.gatewayId")} extra={model ? t("models.permanentAfterCreationReconnectTheModel") : undefined}
        rules={[{ required: true, message: translatedText("models.enterAStableGatewayId") }, { pattern: /^[A-Za-z0-9_.:/-]+$/, message: translatedText("models.useLettersDigitsAndOnly") }]}>
          <Input disabled={!!model} maxLength={150} autoComplete="off"/>
        </Form.Item>
      </div>
      <Form.Item name={["config", "protocol"]} label={t("models.upstreamProtocol")} rules={[{ required: true, message: translatedText("common.required") }]}>
        <Select options={[{ value: "openai", label: t("models.openaiCompatibleChatCompletions") }, { value: "anthropic", label: "Anthropic · Messages" }]}/>
      </Form.Item>
      <Form.Item name={["config", "baseURL"]} label="API Base URL" extra={endpoint ? t("models.requestUrl", { endpoint }) : t("models.enterTheProviderBaseUrlE")}
        rules={[{ required: true, message: translatedText("common.required") }, { validator: (_, value: string) => !value || endpointPreview(value, protocol) ? Promise.resolve() : Promise.reject(translatedText("models.enterAnHttpSUrlWithout")) }]}>
        <Input maxLength={2048} autoComplete="off"/>
      </Form.Item>
      <Form.Item name="apiKey" label="API Key" extra={model?.hasApiKey ? t("models.configuredLeaveBlankToKeepThe") : undefined}
        rules={[{ required: !model?.hasApiKey, whitespace: true, message: translatedText("models.enterTheUpstreamApiKey") }]}>
        <Input.Password maxLength={4096} autoComplete="new-password"/>
      </Form.Item>
      <div className="gateway-form-grid">
        <Form.Item name={["config", "model"]} label={t("models.upstreamModelId")} rules={[{ required: true, whitespace: true, message: translatedText("models.enterTheUpstreamModelId") }]}><Input maxLength={300}/></Form.Item>
        <Form.Item name={["config", "contextWindow"]} label={t("models.contextLengthTokens")} rules={[
          { required: true, type: "integer", min: 1024, max: 2_000_000,
            message: translatedText("models.contextWindowRange", { min: 1024, max: 2_000_000 }) },
        ]}>
          <InputNumber min={1024} max={2_000_000} precision={0}/>
        </Form.Item>
        <Form.Item name={["config", "supportsTools"]} label={t("models.toolCalls")} valuePropName="checked"><Switch aria-label={t("models.toolCalls")}/></Form.Item>
        <Form.Item name={["config", "supportsImages"]} label={t("models.imageInput")} valuePropName="checked"><Switch aria-label={t("models.imageInput")}/></Form.Item>
      </div>
      <Typography.Paragraph type="secondary">{t("models.pricesInCnyPerMillionTokens")}</Typography.Paragraph>
      <div className="gateway-form-grid">
        <Form.Item name={["config", "inputCostPerMillion"]} label={t("models.inputPrice")} rules={[{ required: true, type: "number", min: 0, message: translatedText("models.nonnegativePrice") }]}><InputNumber min={0}/></Form.Item>
        <Form.Item name={["config", "outputCostPerMillion"]} label={t("models.outputPrice")} rules={[{ required: true, type: "number", min: 0, message: translatedText("models.nonnegativePrice") }]}><InputNumber min={0}/></Form.Item>
        <Form.Item name={["config", "cacheReadCostPerMillion"]} label={t("models.cacheReadPrice")} rules={[{ type: "number", min: 0, message: translatedText("models.nonnegativePrice") }]}><InputNumber min={0}/></Form.Item>
        <Form.Item name={["config", "cacheWriteCostPerMillion"]} label={t("models.cacheWritePrice")} rules={[{ type: "number", min: 0, message: translatedText("models.nonnegativePrice") }]}><InputNumber min={0}/></Form.Item>
      </div>
    </Form>
  </WorkDrawer>;
}

/** Manage one system-wide definition per model; candidates and active revisions have distinct status. */
export function ModelAccess({ api, listing }: GatewayPageProps & { listing: UseQueryResult<ModelList, Error> }) {
  const t = useT();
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
  const [receipts, setReceipts] = useState<ReadonlyMap<string, TestReceipt>>(new Map());
  useEffect(() => {
    setReceipts(previous => {
      const matching = new Map<string, TestReceipt>();
      for (const model of listing.data?.models ?? []) {
        const receipt = previous.get(model.id);
        if (receipt && testRequestId(model, receipt)) matching.set(model.id, receipt);
      }
      return matching.size === previous.size ? previous : matching;
    });
  }, [listing.data]);
  const change = useMutation({ mutationFn: async ({ action, model }: Decision) => {
    const path = `${modelsPath}/${model.id}`;
    if (action === "test") return api.receipt<ModelTestResult>(`${path}/test`, "POST");
    if (action === "enable") return api<GatewayModel>(`${path}/enable`, "POST");
    if (action === "delete") return api<{ deleted: boolean }>(path, "DELETE");
    return api<GatewayModel>(path, "PATCH", { enabled: false });
  }, onSuccess: (response, { action, model }) => {
    setDecision(undefined);
    if (action === "test" && "requestId" in response) {
      const receipt = { id: model.id, revision: model.revision, testedAt: response.data.testedAt, requestId: response.requestId };
      setReceipts(previous => new Map(previous).set(model.id, receipt));
      setDetailsId(model.id);
    }
    if (action === "delete" && detailsId === model.id) setDetailsId(undefined);
  }, onSettled: () => client.invalidateQueries({ queryKey: [modelsPath] }) });
  const ask = (action: Decision["action"], model: GatewayModel) => { change.reset(); setDecision({ action, model }); };
  const scopeLabel = (model: GatewayModel) => <>
    {(!model.extensionIds?.length || model.organizationIds === null || model.organizationIds.length > 0 || model.userIds?.length > 0) &&
      <OrganizationScope api={api} organizationIds={model.organizationIds} userIds={model.userIds}/>}
    {model.extensionIds?.map(id => {
      const item = listing.data?.extensions?.find(extension => extension.id === id);
      return <Tag key={id}>{t("models.extension")} {item ? item.key + (item.installed ? "" : t("models.previousGrant")) : id}</Tag>;
    })}
  </>;
  const enableLabel = (model: GatewayModel) => !model.enabled ? t("models.enableModel") : model.activeRevision !== model.revision ? t("models.enableCandidate") : t("models.retryActivation");
  const decisionLabel = decision ? { test: t("models.testConnection"), enable: enableLabel(decision.model), disable: t("models.disableModel"), delete: t("models.deleteModel") }[decision.action] : "";
  return <div className="gateway-stack">
    <div className="gateway-toolbar">
      <Select allowClear aria-label={t("models.filterProtocol")} className="gateway-select" placeholder={t("models.allProtocols")} value={protocol} onChange={setProtocol}
        options={[{ value: "openai", label: protocolLabels.openai }, { value: "anthropic", label: protocolLabels.anthropic }]}/>
    </div>
    {listing.error && <Alert type="error" showIcon title={t("models.couldNotLoadModels")} description={<FailureText failure={listing.error}/>}
      action={<Button size="small" onClick={() => void listing.refetch()}>{t("common.retry")}</Button>}/>}
    {listing.data && !configured && <Alert type="warning" showIcon title={t("models.modelGatewayNotConfigured")} description={t("models.askYourDeploymentAdministratorToCheck")}/>}
    <Table<GatewayModel> rowKey="id" dataSource={protocol ? models.filter((model) => model.config.protocol === protocol) : models}
      loading={listing.isPending} locale={{ emptyText: listing.error ? t("models.unableToLoad") : t("models.noMatchingModels") }} pagination={{ hideOnSinglePage: true }} scroll={{ x: 1000 }}
      columns={[
        { title: t("common.models"), width: 180, render: (_, model) => <><Button type="link" onClick={() => setDetailsId(model.id)}>{model.name}</Button><span className="ms-cell-note">{model.alias}</span></> },
        { title: t("models.protocolModel"), width: 240, render: (_, model) => <>{protocolLabels[model.config.protocol]}<span className="ms-cell-note">{model.config.model}</span><span className="ms-cell-note">{model.config.baseURL}</span></> },
        { title: t("models.versionAndStatus"), width: 175, render: (_, model) => <>
          <Tag color={model.enabled && (!model.lastError || model.testStatus === "failed") ? "success" : "default"}>{model.enabled ? t("models.activeV", { activeRevision: model.activeRevision }) : t("common.notEnabled")}</Tag>
          <span className="ms-cell-note">{t("models.candidateV")}{model.revision} <CandidateTag model={model}/></span>
          {model.lastError && model.testStatus !== "failed" && <Tag color="error">{t("common.configurationError")}</Tag>}
        </> },
        { title: t("common.lastTest"), width: 110, render: (_, model) => <TableDateTime value={model.testedAt}/> },
        { title: t("models.accessScope"), width: 130, render: (_, model) => scopeLabel(model) },
        { title: t("common.actions"), width: 180, fixed: "right", render: (_, model) => <Space size={8} wrap>
          <Button type="link" onClick={() => setDetailsId(model.id)}>{t("common.view")}</Button>
          {permissions["model.update"] && <Button type="link" disabled={!configured} onClick={() => setEditor(model)}>{t("common.edit")}</Button>}
          {permissions["model.test"] && <Button type="link" disabled={!configured} onClick={() => ask("test", model)}>{t("models.test")}</Button>}
          {permissions["model.grant"] && <Button type="link" disabled={!configured} onClick={() => review(model)}>{t("common.access2")}</Button>}
          {canEnableCandidate(model) && permissions["model.enable"] && <Button type="link" disabled={!configured || change.isPending} onClick={() => ask("enable", model)}>{model.enabled && model.activeRevision !== model.revision ? t("models.switch") : enableLabel(model)}</Button>}
          {permissions["model.enable"] && <Button type="link" danger disabled={!model.enabled || change.isPending} onClick={() => ask("disable", model)}>{t("common.disable")}</Button>}
          {permissions["model.delete"] && <Button type="link" danger disabled={change.isPending} onClick={() => ask("delete", model)}>{t("common.delete")}</Button>}
        </Space> },
      ]}/>
    <Typography.Text type="secondary">{t("models.resultsReflectConnectionAndUsageReporting")}</Typography.Text>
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
        if (extensionIds.some(id => !revisions.has(id))) throw new MessageError("models.extensionChangedCloseAndReopenThe");
        return api<GatewayModel>(`${modelsPath}/${entry.id}/organizations`, "PATCH", { organizationIds, userIds, extensionIds,
          extensionRevisions: Object.fromEntries(extensionIds.map(id => [id, revisions.get(id)])), grantRevision: entry.grantRevision });
      }}
      onSaved={() => client.invalidateQueries({ queryKey: [modelsPath] })}/>
    {details && <SystemResourceDrawer open={!editor && !scope} title={details.name} subtitle={details.alias} onClose={() => setDetailsId(undefined)}
      status={<Tag color={details.enabled ? "success" : "default"}>{details.enabled ? t("common.enabled") : t("common.notEnabled")}</Tag>}
      actions={<Space wrap>{permissions["model.update"] && <Button disabled={!configured} onClick={() => setEditor(details)}>{t("common.editSettings")}</Button>}{permissions["model.grant"] && <Button disabled={!configured} onClick={() => review(details)}>{t("common.access2")}</Button>}</Space>}>
      <div className="gateway-stack">
        <Descriptions column={1} size="small" items={[
          { key: "alias", label: t("models.gatewayId"), children: details.alias },
          { key: "active", label: t("common.serviceVersion"), children: details.enabled ? `v${details.activeRevision}` : t("common.notEnabled") },
          { key: "id", label: t("models.modelId"), children: <Typography.Text copyable>{details.id}</Typography.Text> },
          { key: "candidate", label: t("models.candidateVersion"), children: <Space size={8} wrap>v{details.revision} <CandidateTag model={details}/></Space> },
          { key: "scope", label: t("models.accessScope"), children: <Space size={8} wrap>{scopeLabel(details)}
            {permissions["model.grant"] && <Button type="link" disabled={!configured} onClick={() => review(details)}>{t("common.editAccess")}</Button>}</Space> },
          { key: "price", label: t("models.candidateInputOutputPrices"), children: t("models.perMillionTokens", { value: modelPrice(details.config.inputCostPerMillion), value2: modelPrice(details.config.outputCostPerMillion) }) },
        ]}/>
        <Typography.Title level={5} className="ms-subheading">{t("models.latestTestResults")}</Typography.Title>
        {details.testedAt && <Typography.Text type="secondary">{new Date(details.testedAt).toLocaleString(currentLanguage())}</Typography.Text>}
        <TestDetails model={details} requestId={testRequestId(details, receipts.get(details.id))}/>
      </div>
    </SystemResourceDrawer>}
    {decision && <Modal open title={`${decisionLabel} · ${decision.model.name}`} okText={decisionLabel}
      okButtonProps={{ danger: decision.action === "disable" || decision.action === "delete" }} confirmLoading={change.isPending} closable={!change.isPending}
      cancelButtonProps={{ disabled: change.isPending }} mask={{ closable: false }} onCancel={() => { if (!change.isPending) setDecision(undefined); }} onOk={() => change.mutate(decision)}>
      <div className="gateway-stack">
        <Typography.Text>{decision.action === "test" ? t("models.testCandidateVWithAFew", { revision: decision.model.revision }) :
          decision.action === "disable" ? t("models.workspacesAndAgentsWillLoseAccess") :
          decision.action === "delete" ? t("models.permanentlyDeleteAndImmediatelyDisableThis") :
            t("models.authorizedWorkspacesCanUseVerifiedV", { revision: decision.model.revision })}</Typography.Text>
        {change.error && <Alert type="error" showIcon title={<FailureText failure={change.error}/>}/>}
      </div>
    </Modal>}
  </div>;
}
