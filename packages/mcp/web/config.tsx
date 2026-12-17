import { MessageError, errorMessage, requiredTextRules, translatedText, useT } from "@mothership/ui/i18n";
import { FailureText, usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Checkbox, Form, Input, Modal, Radio, Select, Space, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { systemResourceKeyPattern } from "@mothership/publications/contracts";
import type { ResourcePageProps } from "@mothership/publications/web";
import { readReport, submitTest } from "./test-receipts";
import { privateMcpField } from "../contracts";
import { configFor, configInput, formValues, reconcileFields, type Fields, type McpEntry, type Row, type RowKind } from "./config-fields";
import { ConnectionDetails, TestStages } from "./diagnostics";

type EditorForm = ReturnType<typeof Form.useForm<Fields>>[0];

function RowFields({ field, title, form, onChange }: { field: RowKind; title: string; form: EditorForm; onChange: () => void }) {
  const t = useT();
  const values: Row[] = Form.useWatch(field, form) ?? [];
  return <Form.List name={field} rules={[{ validator: async (_, entries: Row[] = []) => {
    const names = entries.map(row => field === "headers" ? row.name?.trim().toLowerCase() : row.name?.trim());
    if (new Set(names).size !== names.length) return Promise.reject(translatedText("mcp.fieldNamesMustBeUnique"));
  }}]}>
    {(rows, { add, remove }, { errors }) => <section className="ms-mcp-fields">
      <div className="ms-mcp-fields-heading"><Typography.Text strong>{title}</Typography.Text>
        <Button size="small" disabled={rows.length >= 50} onClick={() => add({ name: "", value: "", sensitive: false })}>{t(field === "headers" ? "mcp.addHeader" : field === "query" ? "mcp.addParameter" : "mcp.addVariable")}</Button></div>
      {rows.map(({ key, name }) => {
        const row = values[name], forced = privateMcpField(row?.name ?? "");
        const sensitive = forced || !!row?.sensitive;
        return <div key={key} className="ms-mcp-field-row">
          <Form.Item name={[name, "name"]} label={t("common.name")} rules={[{ required: true, whitespace: true, message: translatedText("mcp.enterAFieldName") }]}>
            <Input readOnly={row?.existing} aria-label={t("common.fieldLabel", { group: title, field: t("common.name") })} placeholder={field === "env" ? t("mcp.eGServiceMode") : field === "headers" ? t("mcp.eGXTenant") : t("mcp.eGTenant")}/>
          </Form.Item>
          <div><Form.Item name={[name, "value"]} label={sensitive ? t("mcp.valueSecretWriteOnly") : t("mcp.valueVisible")}
            rules={[{ validator: async (_, value) => { if (!row?.remove && row?.configured && !sensitive && !value) return Promise.reject(translatedText("mcp.reEnterThePreviousSecret")); } }]}>
            {sensitive ? <Input.Password disabled={row?.remove} autoComplete="new-password" aria-label={t("common.fieldLabel", { group: title, field: t("mcp.value") })}
              placeholder={row?.configured ? t("mcp.configuredLeaveBlankToKeep") : t("mcp.enterSecret")}/> : <Input disabled={row?.remove} aria-label={t("common.fieldLabel", { group: title, field: t("mcp.value") })}/>}
          </Form.Item>
          <Form.Item name={[name, "sensitive"]} noStyle valuePropName="checked" getValueProps={value => ({ checked: forced || !!value })}>
            <Checkbox disabled={forced || row?.remove}>{t("mcp.secretWriteOnly")}</Checkbox>
          </Form.Item></div>
          <Button type="link" danger={!row?.remove} onClick={() => { onChange(); if (row?.existing) form.setFieldValue([field, name], { ...row, remove: !row.remove }); else remove(name); }}>{row?.remove ? t("mcp.undoRemoval") : t("common.remove")}</Button>
          <Form.Item name={[name, "existing"]} hidden><Input/></Form.Item>
          <Form.Item name={[name, "configured"]} hidden><Input/></Form.Item>
          <Form.Item name={[name, "remove"]} hidden><Input/></Form.Item>
        </div>;
      })}
      <Form.ErrorList errors={errors}/>
      <Typography.Text type="secondary">{field === "query" ? t("mcp.urlParametersAppearHereCredentialsAre") : t("mcp.generalSettingsAreVisibleAuthenticationTokens")}</Typography.Text>
    </section>}
  </Form.List>;
}

/** Saves a fixed candidate before testing and keeps all edits inside the drawer. */
export function McpEditor({ api, path, entry, onClose, onSaved, onPreview }: {
  api: ResourcePageProps["api"]; path: string; entry?: McpEntry; onClose: () => void; onSaved: (entry: McpEntry) => void; onPreview: (entry: McpEntry) => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const [form] = Form.useForm<Fields>();
  const [saved, setSaved] = useState(entry), [dirty, setDirty] = useState(false), [discard, setDiscard] = useState(false);
  const [closing, setClosing] = useState(false);
  const [testing, setTesting] = useState(false), [duplicateParameters, setDuplicateParameters] = useState(false);
  const urlError = duplicateParameters && t("mcp.duplicateParametersInUrlCheckEach");
  const [conflict, setConflict] = useState(false), [review, setReview] = useState<McpEntry>();
  const reload = useMutation({ mutationFn: () => api<McpEntry>(path + "/" + saved!.id), onSuccess: setReview });
  const prior = configFor(saved), initial = formValues(saved);
  const transport = Form.useWatch("transport", form) ?? initial.transport;
  const environment = Form.useWatch("environment", form) ?? initial.environment;
  const auth = Form.useWatch("auth", form) ?? initial.auth;
  const headerRows: Row[] = Form.useWatch("headers", form) ?? initial.headers ?? [];
  const dropBearer = Form.useWatch("dropBearer", form), dropArgs = Form.useWatch("dropArgs", form);
  const client = useQueryClient();
  const reportKey = [path, saved?.id, "candidate", saved?.draft?.revision];
  const report = useQuery({ queryKey: reportKey, enabled: !!saved?.draft,
    queryFn: ({ signal }) => readReport(client, reportKey, api, path + "/" + saved!.id + "/test", signal),
    refetchInterval: q => testing || q.state.data?.state === "running" ? 900 : false });
  function splitUrl() {
    const raw = form.getFieldValue("url");
    if (typeof raw !== "string" || !URL.canParse(raw)) return;
    const url = new URL(raw);
    if (!url.search) return;
    const names = [...url.searchParams.keys()];
    if (new Set(names).size < names.length) {
      setDuplicateParameters(true); return;
    }
    const rows = new Map<string, Row>((form.getFieldValue("query") ?? []).map((row: Row) => [row.name, row]));
    for (const [name, value] of url.searchParams) {
      const existing = rows.get(name);
      rows.set(name, { ...existing, name, value, sensitive: privateMcpField(name) || !!existing?.sensitive, remove: false });
    }
    url.search = ""; setDuplicateParameters(false); setDirty(true); form.setFieldsValue({ url: url.href, query: [...rows.values()] });
  }
  const submit = useMutation({ mutationFn: async (test: boolean) => {
    if (urlError && transport === "http") throw new MessageError("mcp.duplicateParametersInUrlCheckEach");
    const fields = await form.validateFields().catch((failure: { outOfDate?: boolean }) => {
      throw new MessageError(failure.outOfDate ? "mcp.inputChangedSubmitAgain" : "mcp.checkConfigurationFields");
    });
    let candidate = saved;
    if (dirty || !candidate?.draft) {
      const definition = configInput(fields, prior);
      candidate = saved ? await api<McpEntry>(path + "/" + saved.id + "/draft", "PUT", { name: fields.name, definition, revision: saved.revision })
        : await api<McpEntry>(path, "POST", { key: fields.key, name: fields.name, definition });
      setSaved(candidate); onSaved(candidate); setDirty(false);
      // Replace write-only inputs with presence indicators immediately after persistence.
      form.resetFields(); form.setFieldsValue(formValues(candidate));
    }
    if (test) {
      setTesting(true);
      try {
        const revision = candidate!.draft!.revision;
        await submitTest(client, [path, candidate!.id, "candidate", revision], api, path + "/" + candidate!.id + "/test", revision);
      } finally { setTesting(false); }
    } else onPreview(candidate!);
  }, onError: error => {
    if (saved && "status" in error && error.status === 409) setConflict(true);
  } });
  const working = submit.isPending || reload.isPending, blocked = working || conflict;
  const close = () => { if (!working && !closing) {
    if (dirty) { setClosing(true); setDiscard(true); } else onClose();
  } };
  function acceptReview() {
    if (!review) return;
    const merged = reconcileFields(initial, form.getFieldsValue(true), formValues(review));
    form.setFieldsValue(merged);
    setSaved(review); setReview(undefined); setConflict(false); setDirty(true); submit.reset();
  }
  const result = report.data?.revision === saved?.draft?.revision ? report.data : null;
  return <><WorkDrawer open size={720} dirty={false} navigationDirty={dirty} navigationConfirming={closing} submitting={working} title={t("mcp.configureMcp", { value: transport === "stdio" ? "stdio" : "HTTP" })} onClose={close}
    footer={<div className="ms-mcp-editor-footer"><Typography.Text type="secondary">{t("mcp.testingSavesAndPinsThisCandidate")}</Typography.Text><Space wrap>
      <Button disabled={working} onClick={close}>{t("common.cancel")}</Button>
      {permissions["mcp.test"] && <Button disabled={blocked} loading={testing} onClick={() => submit.mutate(true)}>{result?.state === "failed" && !dirty ? t("mcp.testAgain") : t("mcp.testConfiguration")}</Button>}
      <Button type="primary" loading={submit.isPending && !testing} disabled={blocked} onClick={() => submit.mutate(false)}>{t("common.saveDraft")}</Button></Space></div>}>
    {conflict && <Alert type="warning" showIcon title={review ? t("mcp.checkServerRevision", { revision: review.revision }) : t("mcp.mcpChangedInputKept")}
      description={<Space orientation="vertical" className="ms-full-width">
        {review ? <><Typography.Text strong>{review.draft?.name ?? review.name} · {review.draft ? t("mcp.serverCandidate") : t("common.currentRelease")}</Typography.Text>
          <Typography.Text>{configFor(review)?.description}</Typography.Text>
          {configFor(review) && <ConnectionDetails config={configFor(review)!}/>}
          <Typography.Text>{t("mcp.keepYourEditsAndLoadOther")}</Typography.Text>
          <Button onClick={acceptReview}>{t("mcp.reviewedKeepMyEdits")}</Button></> :
          <Button loading={reload.isPending} onClick={() => reload.mutate()}>{t("mcp.loadLatestSettings")}</Button>}
        {submit.error && <FailureText failure={submit.error}/>}
        {reload.error && <Typography.Text type="danger">{errorMessage(reload.error)}</Typography.Text>}
      </Space>}/>}
    <div inert={working} aria-busy={working}><Form form={form} layout="vertical" disabled={working} initialValues={initial} onFinish={() => { if (!blocked) submit.mutate(false); }} onValuesChange={() => { setDirty(true); submit.reset(); setDuplicateParameters(false); }}>
      <div className="ms-resource-columns">
        <Form.Item name="name" label={t("common.name")} rules={requiredTextRules(120)}><Input placeholder={t("mcp.eGEnterpriseKnowledgeBase")}/></Form.Item>
        <Form.Item name="key" label={t("common.resourceKey")} extra={t("mcp.permanentAfterCreationTheApiUses")} rules={saved ? [] : [{ required: true, pattern: new RegExp(systemResourceKeyPattern),
          message: translatedText("mcp.use164LowercaseLettersDigits") }]}><Input readOnly={!!saved} placeholder={t("mcp.eGKnowledgeBase")}/></Form.Item>
      </div>
      <Form.Item name="description" label={t("common.purpose2")}><Input maxLength={1000} placeholder={t("mcp.describeWhatThisServiceDoes")}/></Form.Item>
      <Form.Item name="transport" label={t("mcp.connectionType")}><Radio.Group options={[{ value: "http", label: "HTTP" }, { value: "stdio", label: "stdio" }]}/></Form.Item>
      {transport === "http" ? <>
        <Form.Item name="url" label={t("mcp.mcpUrl")} extra={t("mcp.enterTheFullStreamableHttpEndpoint")} rules={[
          { required: true, message: translatedText("common.required") },
          { type: "url", message: translatedText("mcp.invalidUrl") },
          { max: 2048, message: translatedText("common.maxLength", { max: 2048 }) },
        ]}>
          <Input onBlur={splitUrl} placeholder="https://service.example.com/mcp"/>
        </Form.Item>
        {urlError && <Alert type="error" title={urlError}/>}
        <div className="ms-resource-columns"><Form.Item name="auth" label={t("mcp.authentication")}><Select options={[
          { value: "none", label: t("mcp.none") }, { value: "bearer", label: "Bearer Token" }, { value: "headers", label: t("mcp.customHeaders") }]}/></Form.Item>
          {auth === "bearer" && <div><Form.Item name="bearer" label="Token"><Input.Password disabled={dropBearer} autoComplete="new-password"
            placeholder={prior?.transport === "http" && prior.hasBearer ? t("mcp.configuredLeaveBlankToKeep") : t("mcp.enterServiceToken")}/></Form.Item>
            {prior?.transport === "http" && prior.hasBearer && <Form.Item name="dropBearer" valuePropName="checked"><Checkbox>{t("mcp.removeCurrentTokenFromCandidateOnly")}</Checkbox></Form.Item>}</div>}</div>
        {prior?.transport === "http" && prior.missingLegacyQuery && <Form.Item name="clearMissingQuery" valuePropName="checked" extra={t("mcp.previousEncryptedParametersUnavailableReEnter")}><Checkbox>{t("mcp.useCurrentParametersAndRemovePrevious")}</Checkbox></Form.Item>}
        {auth === "none" && headerRows.some(row => privateMcpField(row.name ?? "") && !row.remove) && <Alert type="warning" showIcon title={t("mcp.savingWithoutAuthenticationRemovesAuthenticationHeaders")}/>}
        <RowFields title={t("mcp.headers")} field="headers" form={form} onChange={() => setDirty(true)}/><RowFields title={t("mcp.urlParameters")} field="query" form={form} onChange={() => setDirty(true)}/>
      </> : <>
        <Form.Item name="environment" label={t("mcp.runtime")}><Select options={[{ value: "default", label: t("mcp.standardEnvironmentNodeJsPythonUv") }, { value: "custom", label: t("mcp.customCompatibleImage") }]}/></Form.Item>
        {environment === "custom" && <Form.Item name="image" label={t("mcp.containerImage")} rules={[{ required: true, message: translatedText("common.required") }]} extra={t("mcp.imageMustProvideNodeJsAnd")}><Input placeholder="registry.example.com/mcp-runner:1.0"/></Form.Item>}
        <Form.Item name="command" label={t("common.startCommand")} rules={requiredTextRules()}><Input placeholder={t("mcp.eGNpxOrUvx")}/></Form.Item>
        <Form.Item name="args" label={t("mcp.argumentsOnePerLine")} extra={t("mcp.startsWithAnArgumentArrayWithout")}><Input.TextArea disabled={dropArgs} rows={3}
          placeholder={prior?.transport === "stdio" && prior.argsSensitive !== false && prior.argumentCount ? t("mcp.secretArgumentsConfiguredLeaveBlankTo") : "-y\n@company/mcp-package"}/></Form.Item>
        <Form.Item name="argsSensitive" valuePropName="checked"><Checkbox>{t("mcp.containsSecretsAllArgumentsWriteOnly")}</Checkbox></Form.Item>
        {prior?.transport === "stdio" && (prior.argumentCount > 0 || prior.missingArgs) && <Form.Item name="dropArgs" valuePropName="checked"><Checkbox>{t("mcp.removePreviousArguments")}</Checkbox></Form.Item>}
        <RowFields title={t("mcp.environmentVariables")} field="env" form={form} onChange={() => setDirty(true)}/>
      </>}
      <Alert type="info" showIcon title={saved ? t("mcp.savingAndTestingUpdateOnlyThe") : t("mcp.newMcpServicesStartWithNo")}/>
      {dirty && result && <Alert type="warning" showIcon title={t("mcp.settingsChangedTestAgainBeforePublishing")}/>}
      {!dirty && report.error && <Alert type="error" showIcon title={<FailureText failure={report.error}/>}/>}
      {!dirty && (result || testing) && <TestStages result={result} running={testing}/>}
      {!conflict && submit.error instanceof Error && <Alert type="error" showIcon title={<FailureText failure={submit.error}/>}/>}
    </Form></div>
  </WorkDrawer><Modal open={discard} title={t("mcp.discardUnsavedInput")} okText={t("mcp.discardInput")} cancelText={t("common.keepEditing")} onCancel={() => setDiscard(false)} onOk={onClose} afterClose={() => setClosing(false)}>
    {t("mcp.theLastSavedCandidateRemainsAvailable")}</Modal></>;
}
