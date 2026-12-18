import { MessageError, translatedText, useT } from "@mothership/ui/i18n";
import { ApiError, newRequestId } from "@mothership/api/client";
import { Alert, Button, Form, Input, Select, Space, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { FailureText, usePermissions, WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeSource } from "../contracts";
import { ConfigurationSummary, type NativeAction } from "./presentation";
import { basicPatch, knowledgeName, knowledgePath, sourceUnavailableReason, type BasicValues } from "./view";

type LibraryValues = BasicValues & { templateId?: string };

/** The submitted input is part of the server's idempotency check. Keep it with the operation ID. */
export type LibraryCreationAttempt = {
  input: { name: string; description: string; templateId?: string; requestId: string };
  failure?: Error;
};

function unconfirmedCreation(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500 || [408, 499].includes(error.status) ||
    error.code === "OPERATION_UNKNOWN" || error.code === "OPERATION_PENDING";
}

/** Associates a native library or creates an empty library with optional copied configuration. */
export function LibraryCreateDrawer({ api, mode, onClose, onSaved, onNative, nativeDisabled, serviceReady, attempt, onAttempt }: {
  attempt?: LibraryCreationAttempt; onAttempt: (value?: LibraryCreationAttempt) => void;
  api: BrowserApi; mode: "associate" | "create"; onClose: () => void; onSaved: (entry: KnowledgeEntry) => void;
  onNative: NativeAction; nativeDisabled: boolean; serviceReady: boolean;
}) {
  const t = useT();
  const permissions = usePermissions();
  const [form] = Form.useForm<LibraryValues>();
  const [associationId] = useState(() => newRequestId());
  const submitting = useRef(false);
  const templateId = Form.useWatch("templateId", form);
  const catalog = useQuery({ queryKey: [knowledgePath, "catalog"], staleTime: 0,
    queryFn: () => api<KnowledgeSource[]>(`${knowledgePath}/catalog`) });
  const selected = catalog.data?.find(source => source.id === templateId);
  const save = useMutation({ mutationFn: async (values: LibraryValues) => {
    if (!attempt) {
      if (!serviceReady) throw new MessageError("knowledge.knowledgeServiceNotReadyInputKept");
      const current = catalog.data?.find(source => source.id === values.templateId);
      if ((mode === "associate" || values.templateId) && (!current || sourceUnavailableReason(current, mode)))
        throw new MessageError("knowledge.knowledgeBaseUnavailableRefreshAndChoose");
    }
    if (mode === "associate")
      return api<KnowledgeEntry>(`${knowledgePath}/associate`, "POST", { knowledgeBaseId: values.templateId, requestId: associationId });

    const input = attempt?.input ?? { name: values.name.trim(), description: values.description ?? "",
      templateId: values.templateId, requestId: newRequestId() };
    onAttempt({ input });
    try {
      const entry = await api<KnowledgeEntry>(knowledgePath, "POST", input);
      if (typeof entry?.id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(entry.id))
        throw new MessageError("errors.OPERATION_UNKNOWN_UNCONFIRMED");
      onAttempt(undefined);
      return entry;
    } catch (error) {
      const failure = error instanceof Error ? error : new MessageError("errors.OPERATION_UNKNOWN_UNCONFIRMED");
      onAttempt(attempt || unconfirmedCreation(error) ? { input, failure } : undefined);
      throw failure;
    }
  }, onSuccess: onSaved });
  function submit(values: LibraryValues) {
    if (submitting.current) return;
    submitting.current = true;
    save.mutate(values, { onSettled: () => { submitting.current = false; } });
  }
  const operationPending = attempt?.failure instanceof ApiError && attempt.failure.code === "OPERATION_PENDING";
  return <WorkDrawer open title={mode === "create" ? t("knowledge.createKnowledgeBase") : t("knowledge.linkExistingKnowledgeBase")} onClose={onClose}
    onSubmit={() => attempt ? submit(attempt.input) : form.submit()} submitting={save.isPending} dirty={attempt ? false : undefined}
    submitText={attempt ? t("knowledge.retryPreviousCreation") : mode === "create" ? selected ? t("knowledge.copySettingsAndCreate") : t("knowledge.createLibrary") : t("knowledge.link")}
    submitButtonProps={{ disabled: !attempt && (!serviceReady || ((mode === "associate" || !!templateId) && (catalog.isError || catalog.isPending || !selected || !!sourceUnavailableReason(selected, mode)))) }} size={720}>
    {attempt?.failure && <Alert className="knowledge-section" type="warning" showIcon title={<FailureText failure={attempt.failure}/>}
      description={<Space orientation="vertical" className="knowledge-break">
        <span>{attempt.input.name} · {t("knowledge.operationTaskId")} <code>{attempt.input.requestId}</code></span>
        <span>{t("knowledge.inputKeptRetriesUseTheSame")}</span>
        <Button style={{ whiteSpace: "normal", height: "auto" }} disabled={save.isPending || operationPending} onClick={() => {
          save.reset(); onAttempt(undefined);
        }}>{t("errors.knowledgeCreationChecked")}</Button>
      </Space>}/>}
    <Form form={form} layout="vertical" initialValues={attempt?.input} disabled={save.isPending} onFinish={values => { if (!attempt) submit(values); }}>
      {!attempt && save.error && <Alert className="knowledge-section" type="error" showIcon title={<FailureText failure={save.error}/>}/>}
      {catalog.error && <Alert className="knowledge-section" type="error" showIcon title={<FailureText failure={catalog.error}/>}
        action={<Button onClick={() => void catalog.refetch()}>{t("knowledge.retryLoading")}</Button>}/>}
      {mode === "create" && <>
        <Form.Item label={t("knowledge.knowledgeBaseName")} name="name" rules={[{ required: true, whitespace: true, message: translatedText("knowledge.enterAKnowledgeBaseName") }, { max: 120, message: translatedText("common.maxLength", { max: 120 }) }]}><Input maxLength={120} disabled={!!attempt}/></Form.Item>
        <Form.Item label={t("common.purpose2")} name="description" rules={[{ max: 2000, message: translatedText("common.maxLength", { max: 2000 }) }]}><Input.TextArea rows={3} maxLength={2000} disabled={!!attempt}/></Form.Item>
      </>}
      <Form.Item label={mode === "create" ? t("knowledge.configurationTemplateOptional") : t("knowledge.weknoraKnowledgeBase")} name="templateId" rules={[{ required: mode === "associate", message: translatedText("knowledge.chooseAKnowledgeBase") }]}
        extra={mode === "create" ? t("knowledge.leaveBlankForWeknoraDefaultsOr") : undefined}>
        <Select showSearch disabled={!!attempt} allowClear={mode === "create"} optionFilterProp="label" placeholder={mode === "create" ? t("knowledge.useDefaultSettingsIfEmpty") : t("knowledge.selectAnUnlinkedDocumentLibrary")}
          loading={catalog.isPending} options={catalog.data?.map(source => {
            const reason = sourceUnavailableReason(source, mode);
            return { value: source.id, label: `${source.name}${reason ? " · " + reason : ""}`, disabled: !!reason };
          })}/>
      </Form.Item>
      {selected && <div className="knowledge-panel knowledge-section">
        <Typography.Text strong>{selected.name}</Typography.Text>
        <Typography.Paragraph type="secondary">{selected.documents ? t("knowledge.existingDocuments", { count: selected.documents.total }) : t("knowledge.documentCountUnavailable")} · {selected.type}</Typography.Paragraph>
        <ConfigurationSummary configuration={selected.configuration}/>
      </div>}
      <Alert type="info" showIcon title={mode === "create" ? selected ? t("knowledge.createAnEmptyLibraryWithCopied") : t("knowledge.createAnEmptyLibraryWithDefaults") : t("knowledge.useTheOriginalDocumentsAndSettings")}
        description={mode === "create" ? selected ? t("knowledge.onlySettingsAreCopiedDocumentsGrants") : t("knowledge.adjustWeknoraDefaultsInAdvancedSettings")
          : t("knowledge.linkingKeepsDocumentsAdvancedSettingsAnd")}/>
      <Space wrap className="knowledge-section">
        <Button onClick={() => void catalog.refetch()} loading={catalog.isFetching}>{t("knowledge.refreshList")}</Button>
        {permissions["knowledge.native"] && <Button disabled={nativeDisabled} onClick={() => onNative()}>{t("knowledge.createInWeknora")}</Button>}
      </Space>
    </Form>
  </WorkDrawer>;
}

/** Holds the reviewed snapshot while upstream refreshes, and only patches edited name/description fields. */
export function LibraryBasicDrawer({ api, entry: openedEntry, onClose, canWrite }: { api: BrowserApi; entry: KnowledgeEntry; onClose: () => void; canWrite: boolean }) {
  const t = useT();
  const [baseline] = useState(openedEntry);
  const [entry, setEntry] = useState(openedEntry);
  const [form] = Form.useForm<BasicValues>();
  const [reviewed, setReviewed] = useState(false);
  const client = useQueryClient();
  const reload = useMutation({ mutationFn: () => api<KnowledgeEntry>(`${knowledgePath}/${entry.id}`), onSuccess: fresh => {
    setEntry(fresh); setReviewed(true); save.reset();
  } });
  const save = useMutation({ mutationFn: async (values: BasicValues) => {
    if (!canWrite) throw new MessageError("knowledge.upstreamWritesUnavailableInputKeptFor");
    const patch = basicPatch(entry, values, entry.revision, baseline);
    if (patch.name === undefined && patch.description === undefined) return entry;
    return api<KnowledgeEntry>(`${knowledgePath}/${entry.id}`, "PATCH", patch);
  }, onSuccess: async () => { await client.invalidateQueries({ queryKey: [knowledgePath] }); onClose(); } });
  return <WorkDrawer open title={t("knowledge.editNameAndDescription", { value: knowledgeName(entry) })} onClose={onClose} onSubmit={() => form.submit()}
    submitting={save.isPending || reload.isPending} submitButtonProps={{ disabled: !canWrite }}>
    <Form form={form} layout="vertical" initialValues={{ name: baseline.source?.name, description: baseline.source?.description ?? "" }}
      disabled={save.isPending || reload.isPending} onFinish={values => save.mutate(values)}>
      {save.error && <Alert className="knowledge-section" type="error" showIcon title={<FailureText failure={save.error}/>}
        description={t("knowledge.inputKeptReloadAndReviewThe")}
        action={<Button onClick={() => reload.mutate()}>{t("knowledge.loadLatestValues")}</Button>}/>}
      {reload.error && <Alert className="knowledge-section" type="error" title={<FailureText failure={reload.error}/>}/>}
      {reviewed && <Alert className="knowledge-section" type="warning" showIcon title={t("knowledge.latestRevisionLoadedDraftKept")}
        description={<><div>{t("knowledge.currentName")}{entry.source?.name ?? t("knowledge.unavailable")}</div><div>{t("knowledge.currentDescription")}{entry.source?.description || "—"}</div><div>{t("knowledge.checkYourInputBeforeSavingThe")}</div></>}/>}
      <Form.Item label={t("knowledge.knowledgeBaseName")} name="name" rules={[{ required: true, whitespace: true, message: translatedText("knowledge.enterAKnowledgeBaseName") }, { max: 120, message: translatedText("common.maxLength", { max: 120 }) }]}><Input maxLength={120}/></Form.Item>
      <Form.Item label={t("common.purpose2")} name="description" rules={[{ max: 2000, message: translatedText("common.maxLength", { max: 2000 }) }]}><Input.TextArea rows={4} maxLength={2000}/></Form.Item>
      <Typography.Paragraph type="secondary">{t("knowledge.onlyChangedFieldsAreSavedTo")}</Typography.Paragraph>
    </Form>
  </WorkDrawer>;
}
