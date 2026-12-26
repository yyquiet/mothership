import { MessageError, translate, translatedText, useT } from "@mothership/ui/i18n";
import { organizationGrantLabels, OrganizationGrantDrawer, SystemResourceDrawer } from "@mothership/publications/web";
import { useEffect, useState } from "react";
import { Alert, Button, Descriptions, Form, Input, InputNumber, Modal, Select, Space, Switch, Tag, Typography } from "antd";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { FailureText, SearchOutlined, KeyOutlined, ThemeEmblem, ResourceActions, ResourceBrowser, ResourceInspector, ResourceRowContent, ResourceSection, ReadinessList, StatusBadge, usePermissions, TableDateTime, WorkDrawer } from "@mothership/ui";
import type { CreateGatewayModel, GatewayModel, GatewayModelConfig, ModelTestResult } from "../contracts";
import { testRequestId, type TestReceipt, canEnableCandidate, candidateVerification, count, hasConfigurationError, hasWorkbenchGrant, matchesModelSearch, matchesModelStatus, nextModelAction, modelPrice, type GatewayPageProps, type ModelList, type ModelStatusFilter, modelsPath } from "./gateway-view";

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
type ModelAction = {
  key: Decision["action"] | "view" | "edit" | "grant";
  label: string;
  allowed: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
};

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
  const verification = candidateVerification(model);
  const tone = verification === "failed" ? "error" : verification === "verified" ? "success" : "neutral";
  return <StatusBadge tone={tone}>{testLabels[verification]}</StatusBadge>;
}

function TestDetails({ model, requestId }: { model: GatewayModel; requestId?: string }) {
  const t = useT();
  const result = model.testResult;
  const first = result?.checks.find(check => check.status === "failed");
  const failure = ({ code, message, details }: ModelTestResult["checks"][number]) => ({ code, message, details, requestId });
  return <>
    {hasConfigurationError(model) && <Alert type="error" showIcon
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
export function ModelEditor({ model, api, close, onCreated }: GatewayPageProps & {
  model?: GatewayModel; close: () => void; onCreated?: (id: string) => void;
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
      return api<GatewayModel>(modelsPath, "POST", create);
    }
  }, onSuccess: created => {
    if (created) onCreated?.(created.id);
    close();
  }, onSettled: () => client.invalidateQueries({ queryKey: [modelsPath] }) });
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
      <Form.Item name={["config", "baseURL"]} label={t("models.baseUrl")} extra={endpoint ? t("models.requestUrl", { endpoint }) : t("models.enterTheProviderBaseUrlE")}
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
export function ModelAccess({ api, listing, catalog, createdId, onRevealed }: GatewayPageProps & {
  listing: UseQueryResult<ModelList, Error>; catalog?: ModelList; createdId?: string; onRevealed: () => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const [editor, setEditor] = useState<GatewayModel>();
  // 冻结同一份查询结果，防止后台刷新把旧确认指向重装后的同名扩展。
  const [scope, setScope] = useState<{ model: GatewayModel; extensions: ModelList["extensions"] }>();
  const unavailable = listing.isError && !catalog;
  const review = (model: GatewayModel) => setScope({ model, extensions: catalog?.extensions ?? [] });
  const [detailsId, setDetailsId] = useState<string>();
  const [decision, setDecision] = useState<Decision>();
  const [selectedId, setSelectedId] = useState<string>();
  const [search, setSearch] = useState("");
  const [protocol, setProtocol] = useState<GatewayModelConfig["protocol"]>();
  const [status, setStatus] = useState<ModelStatusFilter>();
  const models = catalog?.models ?? [];
  const details = models.find(({ id }) => id === detailsId);
  const configured = catalog?.configured === true;
  const [receipts, setReceipts] = useState<ReadonlyMap<string, TestReceipt>>(new Map());
  useEffect(() => {
    setReceipts(previous => {
      const matching = new Map<string, TestReceipt>();
      for (const model of catalog?.models ?? []) {
        const receipt = previous.get(model.id);
        if (receipt && testRequestId(model, receipt)) matching.set(model.id, receipt);
      }
      return matching.size === previous.size ? previous : matching;
    });
  }, [catalog]);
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
  const organizationLabels = organizationGrantLabels(catalog?.organizations ?? []);
  const organizationLabel = (model: GatewayModel, expanded = false) => model.organizationIds === null
    ? t("publications.allActiveOrganizations")
    : model.organizationIds.length ? expanded
      ? model.organizationIds.map(id => organizationLabels.get(id) ?? id).join(t("common.listSeparator"))
      : t("publications.selectedOrganizations", { count: model.organizationIds.length })
      : t("common.none");
  const extensionLabel = (id: string) => {
    const item = catalog?.extensions?.find(extension => extension.id === id);
    return item ? item.key + (item.installed ? "" : t("models.previousGrant")) : id;
  };
  const scopeLabel = (model: GatewayModel) => <div className="model-access-scope">
    {hasWorkbenchGrant(model) || model.extensionIds?.length ? <>
      {(model.organizationIds === null || model.organizationIds.length > 0) && <span>{organizationLabel(model)}</span>}
      {!!model.userIds?.length && <span>{t("publications.selectedUsers2", { count: model.userIds.length })}</span>}
      {!!model.extensionIds?.length && <span>{t("models.selectedExtensions", { count: model.extensionIds.length })}</span>}
    </> : <span>{t("publications.noGrants")}</span>}
  </div>;
  const grantSummary = (model: GatewayModel) => <Descriptions column={1} size="small" items={[
    { key: "organizations", label: t("common.organization"), children: organizationLabel(model, true) },
    { key: "users", label: t("publications.selectedUsers"), children: model.userIds?.length
      ? t("publications.selectedUsers2", { count: model.userIds.length }) : t("common.none") },
    { key: "extensions", label: t("common.consoleExtensions"), children: model.extensionIds?.length
      ? model.extensionIds.map(extensionLabel).join(t("common.listSeparator")) : t("common.none") },
  ]}/>;
  const enableLabel = (model: GatewayModel) => !model.enabled ? t("models.enableModel") : model.activeRevision !== model.revision ? t("models.enableCandidate") : t("models.retryActivation");
  const decisionLabel = decision ? { test: t("models.testConnection"), enable: enableLabel(decision.model), disable: t("models.disableModel"), delete: t("models.deleteModel") }[decision.action] : "";
  const matches = models.filter(model => (!protocol || model.config.protocol === protocol) && matchesModelStatus(model, status) && matchesModelSearch(model, search));
  const created = createdId ? models.find(model => model.id === createdId) : undefined;
  const hiddenBySearch = created && !matchesModelSearch(created, search);
  // Wait for the refreshed catalog before selecting a model on another page.
  useEffect(() => {
    if (!created) return;
    if (hiddenBySearch) setSearch("");
    if (protocol && created.config.protocol !== protocol) setProtocol(undefined);
    if (!matchesModelStatus(created, status)) setStatus(undefined);
    setSelectedId(created.id);
    onRevealed();
  }, [created, hiddenBySearch, protocol, status, onRevealed]);
  const activeTone = (model: GatewayModel) => model.enabled && !hasConfigurationError(model) ? "success" : "neutral";
  const renderStatus = (model: GatewayModel) => {
    if (!model.enabled && model.testStatus === "failed" && !hasConfigurationError(model)) return <CandidateTag model={model}/>;
    return <Space size={4} wrap>
      <StatusBadge tone={model.enabled ? activeTone(model) : "warning"}>{t(model.enabled ? "common.enabled" : "common.notEnabled")}</StatusBadge>
      {model.testStatus === "failed" && <StatusBadge tone="error">{t("models.candidateVerificationFailed")}</StatusBadge>}
      {hasConfigurationError(model) && <StatusBadge tone="error">{t("common.configurationError")}</StatusBadge>}
    </Space>;
  };
  const actionsFor = (model: GatewayModel) => ([
    { key: "view", label: t("common.viewDetails"), allowed: true, onClick: () => setDetailsId(model.id) },
    { key: "edit", label: t("common.editSettings"), allowed: !!permissions["model.update"], disabled: !configured, onClick: () => setEditor(model) },
    { key: "test", label: t("models.testConnection"), allowed: !!permissions["model.test"], disabled: !configured, onClick: () => ask("test", model) },
    { key: "grant", label: t("models.manageAccess"), allowed: !!permissions["model.grant"], disabled: !configured, onClick: () => review(model) },
    { key: "enable", label: enableLabel(model), allowed: canEnableCandidate(model) && !!permissions["model.enable"], disabled: !configured || change.isPending, onClick: () => ask("enable", model) },
    { key: "disable", label: t("models.disableModel"), allowed: !!permissions["model.enable"], disabled: !model.enabled || change.isPending, danger: true, onClick: () => ask("disable", model) },
    { key: "delete", label: t("models.deleteModel"), allowed: !!permissions["model.delete"], disabled: change.isPending, danger: true, onClick: () => ask("delete", model) },
  ] satisfies ModelAction[]).filter(action => action.allowed);
  const versionHint = (model: GatewayModel) => model.enabled && model.activeRevision !== model.revision
    ? t("models.servingDifferentRevision", { active: model.activeRevision, candidate: model.revision }) : undefined;
  const modelConfiguration = (model: GatewayModel, showCandidateStatus = true) => <Descriptions column={1} size="small" items={[
    { key: "alias", label: t("models.gatewayId"), children: <span className="model-technical">{model.alias}</span> },
    { key: "upstream", label: t("models.upstreamModelId"), children: <span className="model-technical">{model.config.model}</span> },
    { key: "protocol", label: t("models.upstreamProtocol"), children: protocolLabels[model.config.protocol] },
    { key: "candidate", label: t("models.candidateVersion"), children: <Space size={8} wrap>v{model.revision} {showCandidateStatus && <CandidateTag model={model}/>}</Space> },
    { key: "test", label: t("common.lastTest"), children: <TableDateTime value={model.testedAt}/> },
    { key: "price", label: t("models.candidateInputOutputPrices"), children: t("models.perMillionTokens", { value: modelPrice(model.config.inputCostPerMillion), value2: modelPrice(model.config.outputCostPerMillion) }) },
  ]}/>;
  const renderSummary = (model: GatewayModel) => {
    const actions = actionsFor(model);
    const verification = candidateVerification(model);
    const granted = hasWorkbenchGrant(model);
    const next = nextModelAction(model);
    const primary = actions.find(action => action.key === next && !action.disabled) ?? actions.find(action => action.key === "view");
    const grant = actions.find(action => action.key === "grant");
    const hint = versionHint(model);
    const availability = !configured ? t("models.modelGatewayNotConfigured")
      : hasConfigurationError(model) ? t("models.availabilityUnconfirmed")
      : !granted ? t("models.noWorkbenchGrants")
      : !model.enabled ? next === "enable" ? t("models.workbenchEnableVersion", { revision: model.revision }) : t("models.workbenchNotEnabled")
      : t("models.workbenchGranted");
    const testHint = model.testStatus === "failed" ? t("models.candidateTestFailed")
      : next === "test" ? t("models.candidateNeedsTest") : undefined;
    return <>
      <ResourceSection title={t("models.inspectDetails")}
        extra={grant && primary?.key !== "grant" && <Button data-resource-handoff size="small" icon={<KeyOutlined aria-hidden="true"/>} disabled={grant.disabled} onClick={grant.onClick}>{grant.label}</Button>}>
        <ReadinessList items={[
          { label: t("models.connectionVerification"), value: testLabels[verification], tone: verification === "verified" ? "success" : verification === "failed" ? "error" : "warning" },
          { label: t("models.memberAccess"), value: t(granted ? "models.workbenchAccessGranted" : "publications.noGrants"), tone: granted ? "success" : "warning" },
          { label: t("models.effectiveVersion"), value: model.enabled ? `v${model.activeRevision}` : t("common.notEnabled"), tone: hasConfigurationError(model) ? "warning" : model.enabled ? "success" : "warning" },
        ]}/>
        <Typography.Paragraph type="secondary">{availability}</Typography.Paragraph>
        {hint && <Typography.Paragraph type="secondary">{hint}</Typography.Paragraph>}
        {testHint && <Typography.Paragraph type="secondary">{testHint}</Typography.Paragraph>}
        <details key={model.id}>
          <summary>{t("models.modelConfiguration")}</summary>
          {modelConfiguration(model, false)}
        </details>
      </ResourceSection>
      <ResourceSection title={<><ThemeEmblem kind="organization"/>{t("common.access")}</>}>{grantSummary(model)}</ResourceSection>
      <ResourceSection title={t("common.actions")}>
        <ResourceActions primary={primary && <Button data-resource-handoff type="primary" onClick={primary.onClick}>{primary.key === "enable"
          ? t("models.activateVersionAction", { action: primary.label, revision: model.revision })
          : primary.key === "grant" ? t("models.setAccessScope")
          : primary.key === "test" && model.testStatus === "failed" ? t("models.retest") : primary.label}</Button>}>
          {actions.filter(action => action.key !== "grant" && action.key !== primary?.key).map(action =>
            <Button data-resource-handoff key={action.key} type="link" danger={action.danger} disabled={action.disabled} onClick={action.onClick}>{action.label}</Button>)}
        </ResourceActions>
      </ResourceSection>
    </>;
  };
  const filtered = !!(search || protocol || status);
  const clearFilters = () => { setSearch(""); setProtocol(undefined); setStatus(undefined); };
  const emptyText = unavailable ? t("models.unableToLoad") : filtered ? <>
    <div>{t("models.noMatchingModels")}</div>
    <Button type="link" onClick={clearFilters}>{t("models.clearFilters")}</Button>
  </> : t("models.noConnectedModels");
  const toolbar = <div className="ms-toolbar model-access-filters">
    <Input allowClear prefix={<SearchOutlined aria-hidden="true"/>} aria-label={t("models.searchModels")} placeholder={t("models.searchModels")}
      value={search} onChange={e => setSearch(e.target.value)}/>
    <Select allowClear popupMatchSelectWidth={false} aria-label={t("models.filterProtocol")} className="model-filter-select" placeholder={t("models.allProtocols")} value={protocol} onChange={setProtocol}
      options={[{ value: "openai", label: protocolLabels.openai }, { value: "anthropic", label: protocolLabels.anthropic }]}/>
    <Select allowClear popupMatchSelectWidth={false} aria-label={t("models.filterStatus")} className="model-filter-select" placeholder={t("common.allStatuses")} value={status} onChange={setStatus}
      options={[
        { value: "enabled", label: t("common.enabled") }, { value: "disabled", label: t("common.notEnabled") },
        { value: "failed", label: t("models.verificationFailed") }, { value: "untested", label: t("models.unverified") },
        { value: "configurationError", label: t("common.configurationError") },
      ]}/>
  </div>;
  return <div className="gateway-stack">
    {listing.error && <Alert type="error" showIcon title={t("models.couldNotLoadModels")} description={<FailureText failure={listing.error}/>}
      action={<Button size="small" onClick={() => void listing.refetch()}>{t("common.retry")}</Button>}/>}
    {catalog && !configured && <Alert type="warning" showIcon title={t("models.modelGatewayNotConfigured")} description={t("models.askYourDeploymentAdministratorToCheck")}/>}
    <ResourceBrowser<GatewayModel> kind="model" label={t("common.models")} items={matches} loading={listing.isPending} error={unavailable}
      selection={{ id: selectedId, onChange: setSelectedId }} toolbar={toolbar} columns={[t("models.modelName"), t("common.access"), t("common.status")]} emptyText={emptyText}
      renderItem={(model) => <ResourceRowContent
        identity={<><strong>{model.name}</strong><span className="ms-cell-note model-technical">{model.alias}</span></>}
        scope={scopeLabel(model)} status={renderStatus(model)}/>}
      renderInspector={(model) => <ResourceInspector kind="model" title={model.name} classification={protocolLabels[model.config.protocol]} subtitle={model.config.model}
        status={renderStatus(model)}>
        {renderSummary(model)}
      </ResourceInspector>}/>
    <Typography.Text type="secondary">{t("models.resultsReflectConnectionAndUsageReporting")}</Typography.Text>
    {editor && <ModelEditor model={editor} api={api} close={() => setEditor(undefined)}/>}
    <OrganizationGrantDrawer resourceFailure={unavailable ? listing : undefined} api={api} path={modelsPath} entry={scope?.model} open={!!scope} onClose={() => setScope(undefined)}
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
          { key: "id", label: t("models.modelId"), children: <Typography.Text copyable>{details.id}</Typography.Text> },
          { key: "active", label: t("common.serviceVersion"), children: details.enabled ? `v${details.activeRevision}` : t("common.notEnabled") },
        ]}/>
        {versionHint(details) && <Alert type="info" showIcon title={versionHint(details)}/>}
        {modelConfiguration(details)}
        <Descriptions column={1} size="small" items={[
          { key: "endpoint", label: t("models.baseUrl"), children: <span className="model-technical">{details.config.baseURL}</span> },
          { key: "context", label: t("models.contextLengthTokens"), children: count(details.config.contextWindow) },
          { key: "tools", label: t("models.toolCalls"), children: t(details.config.supportsTools ? "models.supported" : "models.notSupported") },
          { key: "images", label: t("models.imageInput"), children: t(details.config.supportsImages ? "models.supported" : "models.notSupported") },
        ]}/>
        {grantSummary(details)}
        <Typography.Title level={5} className="ms-subheading">{t("models.latestTestResults")}</Typography.Title>
        <TestDetails model={details} requestId={testRequestId(details, receipts.get(details.id))}/>
      </div>
    </SystemResourceDrawer>}
    {decision && <Modal open title={`${decisionLabel} · ${decision.model.name}`} okText={decisionLabel} cancelText={t("common.cancel")}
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
