import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Checkbox, Descriptions, Empty, Form, Input, Modal, Radio, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { FailureText, usePermissions, TableDateTime, usePageLeaveRegistration, type BrowserApi } from "@mothership/ui";
import type { KnowledgeOperation, KnowledgeOperationReview } from "../contracts";
import type { NativeAction } from "./presentation";
import { buildResolutionRequest, canResolveOperation, knowledgePath, resolutionFormState, type ReplacementAbandonMode } from "./view";

const operationNames: Record<string, string> = { get file() { return translate("knowledge.uploadFiles"); }, get text() { return translate("knowledge.addText"); }, get url() { return translate("knowledge.importWebpage"); }, get retry() { return translate("knowledge.retryProcessing"); },
  get "text-update"() { return translate("knowledge.editText2"); }, get replace() { return translate("knowledge.replaceDocument2"); }, get delete() { return translate("knowledge.deleteDocument"); }, get create() { return translate("knowledge.createFromSettings"); }, get associate() { return translate("knowledge.linkExistingLibrary"); } };
const statusNames: Record<string, string> = { get started() { return translate("knowledge.startedVerifyResult"); }, get unknown() { return translate("knowledge.resultUnknown"); }, get failed() { return translate("knowledge.executionFailed"); }, get pending() { return translate("knowledge.pending"); },
  get waiting() { return translate("knowledge.awaitingProcessingResult"); }, get uploaded() { return translate("knowledge.uploadedVerifyResult"); }, get deleting() { return translate("knowledge.cleaningUp"); }, get abandoning() { return translate("knowledge.verifyingRequestToStopTracking"); }, get complete() { return translate("common.completed"); },
  get created() { return translate("knowledge.createdAwaitingLink"); }, get resolved() { return translate("knowledge.recoveryVerified"); }, get abandoned() { return translate("knowledge.trackingStopped"); }, get rejected() { return translate("common.notStarted"); } };

/** Shows actual task status and safe locators without copying content or interpreting unknown outcomes as success. */
export function KnowledgeOperations({ api, resourceId, configured, onNative, nativeDisabled }: {
  api: BrowserApi; resourceId: string; configured: boolean; onNative: NativeAction; nativeDisabled: boolean;
}) {
  const t = useT();
  const permissions = usePermissions();
  const [selected, setSelected] = useState<KnowledgeOperation>();
  const operations = useQuery({ queryKey: [knowledgePath, resourceId, "operations"],
    queryFn: () => api<KnowledgeOperation[]>(`${knowledgePath}/${resourceId}/operations`),
    refetchInterval: query => query.state.data?.some(item => canResolveOperation(item.status) || item.status === "abandoning") ? 3000 : false });
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <div className="knowledge-section-heading"><Typography.Title level={5}>{t("knowledge.documentOperationsAndRecovery")}</Typography.Title>
      <Space wrap>{permissions["knowledge.native"] && <Button disabled={nativeDisabled} onClick={() => onNative(resourceId)}>{t("knowledge.verifyInWeknora")}</Button>}
        <Button loading={operations.isFetching} onClick={() => void operations.refetch()}>{t("knowledge.refreshTasks")}</Button></Space></div>
    <Typography.Paragraph type="secondary">{t("knowledge.checkUnknownOrInterruptedWritesIn")}</Typography.Paragraph>
    {operations.error && <Alert type="error" showIcon title={<FailureText failure={operations.error}/>} action={<Button onClick={() => void operations.refetch()}>{t("knowledge.retryLoading")}</Button>}/>}
    <Table<KnowledgeOperation> rowKey="id" size="small" pagination={{ hideOnSinglePage: true, pageSize: 10 }} loading={operations.isPending}
      scroll={{ x: 830 }} dataSource={operations.isError ? [] : operations.data} locale={{ emptyText: operations.isError ? t("knowledge.couldNotLoadTasks") : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("knowledge.noDocumentTasks")}/> }} columns={[
        { title: t("knowledge.operationTaskId"), width: 230, render: (_, operation) => <><strong>{operationNames[operation.kind] ?? operation.kind}</strong><div className="ms-cell-note knowledge-break">{operation.id}</div></> },
        { title: t("knowledge.actualStatus"), width: 150, render: (_, operation) => <Tag color={operation.status === "failed" || operation.status === "unknown" ? "error"
          : ["complete", "resolved", "abandoned"].includes(operation.status) ? "success" : "warning"}>{statusNames[operation.status] ?? operation.status}</Tag> },
        { title: t("knowledge.documentId"), width: 210, render: (_, operation) => <div className="knowledge-break">
          <div>{t("knowledge.original")}{operation.targetId ?? "—"}</div><div className="ms-cell-note">{t("knowledge.new")}{operation.upstreamId ?? "—"}</div>
        </div> },
        { title: t("knowledge.updated"), width: 125, render: (_, operation) => <TableDateTime value={operation.updatedAt}/> },
        { title: t("common.actions"), width: 115, fixed: "right", render: (_, operation) => <Space size={8} wrap>
          {canResolveOperation(operation.status) ? permissions["knowledge.write"] && <Button type="link" disabled={!configured} onClick={() => setSelected(operation)}>{t("knowledge.verifyRecovery")}</Button> : "—"}
        </Space> },
      ]}/>
    {selected && <ResolveOperationDialog key={selected.id} api={api} resourceId={resourceId} operation={selected} configured={configured}
      onClose={() => setSelected(undefined)} onNative={onNative} nativeDisabled={nativeDisabled}/>}
  </Space>;
}

/** Requires a specific administrator decision before the server verifies an interrupted native operation. */
function ResolveOperationDialog({ api, resourceId, operation: openedOperation, configured, onClose, onNative, nativeDisabled }: {
  api: BrowserApi; resourceId: string; operation: KnowledgeOperation; configured: boolean; onClose: () => void; onNative: NativeAction; nativeDisabled: boolean;
}) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const [review, setReview] = useState<KnowledgeOperationReview>();
  const operation = review?.operation ?? openedOperation;
  const [decision, setDecision] = useState<"verified" | "abandon">();
  const [abandonMode, setAbandonMode] = useState<ReplacementAbandonMode>();
  const [upstreamId, setUpstreamId] = useState(openedOperation.upstreamId ?? "");
  const [verifiedNative, setVerifiedNative] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const path = `${knowledgePath}/${resourceId}/operations/${operation.id}`;
  const loadReview = () => api<KnowledgeOperationReview>(path);
  const reload = useMutation({ mutationFn: async () => {
    const next = await loadReview();
    setReview(next);
    if (next.operation.upstreamId) setUpstreamId(next.operation.upstreamId);
    setDecision(undefined);
    setAbandonMode(undefined);
    setVerifiedNative(false);
    setConfirmCleanup(false);
  } });
  const current = useQuery({ queryKey: [knowledgePath, resourceId, "resolution", operation.id], staleTime: 0,
    queryFn: loadReview });
  useEffect(() => {
    if (!review && current.data) {
      setReview(current.data);
      if (current.data.operation.upstreamId && !upstreamId) setUpstreamId(current.data.operation.upstreamId);
    }
  }, [review, current.data, upstreamId]);
  const formInput = { operation, review, configured, decision, abandonMode, upstreamId, verifiedNative, confirmCleanup };
  const {
    deletion, reviewDeleteHistory, confirmingAbandonment, confirmingDeletion,
    allowVerify, allowAbandon, replacementAbandon, canAbandonWithoutReplacement,
    abandonWithoutReplacement, abandonDeleteReplacement, effectiveUpstreamId, showUpstreamInput, canSubmit,
  } = resolutionFormState(formInput);
  const additive = ["file", "text", "url"].includes(operation.kind);
  const verifyLabel = reviewDeleteHistory ? t("knowledge.keepReplacementDocument")
    : confirmingDeletion && allowVerify ? t("knowledge.verifyNativeDeletion") : t("knowledge.verifiedComplete");
  const abandonLabel = reviewDeleteHistory ? t("knowledge.keepOriginalDocument")
    : confirmingAbandonment ? t("knowledge.verifyNativeDeletion")
    : operation.kind === "replace"
      ? (operation.upstreamId ? t("knowledge.deleteVerifiedReplacementKeepOriginalAnd") : t("knowledge.abandonReplacementKeepOriginalAndStop"))
    : additive ? t("knowledge.stopTrackingAndKeepAnyNew") : t("knowledge.stopTrackingAndKeepCurrentUpstream");
  const save = useMutation({ mutationFn: async () => {
    return api(`${path}/resolve`, "POST", buildResolutionRequest(formInput));
  }, onSuccess: async () => { await client.invalidateQueries({ queryKey: [knowledgePath] }); onClose(); } });
  usePageLeaveRegistration(true, { dirty: false, pending: save.isPending || reload.isPending });
  const operationError = save.error ?? current.error ?? reload.error;
  const busy = save.isPending || reload.isPending;
  return <Modal open title={t("knowledge.verifyUpstreamResult")} onCancel={onClose} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}
    okText={abandonDeleteReplacement ? t("knowledge.deleteReplacementAndStopTracking") : decision === "abandon" && !confirmingDeletion ? t("knowledge.confirmStopTracking") : t("knowledge.submitVerification")} cancelText={t("common.cancel")} confirmLoading={save.isPending} cancelButtonProps={{ disabled: busy }}
    okButtonProps={{ disabled: busy || !canSubmit, danger: abandonDeleteReplacement }}
    onOk={() => save.mutate()}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      <Alert type="warning" showIcon title={t("knowledge.checkWeknoraBeforeSubmittingYourDecision")}
        description={t(reviewDeleteHistory ? "errors.KNOWLEDGE_LEGACY_REPLACEMENT_UNCONFIRMED"
          : confirmingDeletion ? "errors.KNOWLEDGE_DELETE_CONFIRMATION_REQUIRED" : "knowledge.neverGuessADocumentIdOngoing")}/>
      {permissions["knowledge.native"] && <Button disabled={nativeDisabled || busy} onClick={() => onNative(resourceId)}>{t("knowledge.verifyInWeknora2")}</Button>}
      <Descriptions size="small" column={1} items={[
        { key: "operation", label: t("common.task"), children: <span className="knowledge-break">{operationNames[operation.kind] ?? operation.kind} · {operation.id}</span> },
        { key: "status", label: t("knowledge.currentStatus"), children: statusNames[operation.status] ?? operation.status },
        { key: "target", label: t("knowledge.originalDocumentId"), children: <span className="knowledge-break">{operation.targetId ?? "—"}</span> },
        ...(reviewDeleteHistory ? [{ key: "replacement", label: t("knowledge.newDocumentIdIfCreated"),
          children: <span className="knowledge-break">{operation.upstreamId ?? "—"}</span> }] : []),
        ...(review?.original ? [{ key: "original", label: t("knowledge.originalDocumentVersion"),
          children: <span className="knowledge-break">{review.original.title}{review.original.updatedAt && <> · <TableDateTime value={review.original.updatedAt}/></>}</span> }] : []),
      ]}/>
      {operationError && <Alert type="error" showIcon title={<FailureText failure={operationError}/>}
        description={t("knowledge.selectionAndIdKeptReloadThe")}
        action={<Button disabled={busy} onClick={() => { save.reset(); reload.mutate(); }}>{t("knowledge.reloadStatus")}</Button>}/>}
      <Form layout="vertical" disabled={busy}>
        <Form.Item label={t("knowledge.verificationOutcome")} required><Radio.Group value={decision} onChange={event => { setDecision(event.target.value); setAbandonMode(undefined); setVerifiedNative(false); setConfirmCleanup(false); }}>
          <Space orientation="vertical"><Radio value="verified" disabled={!allowVerify}>{verifyLabel}</Radio>
            {!deletion && <Radio value="abandon" disabled={!allowAbandon}>{abandonLabel}</Radio>}</Space>
        </Radio.Group></Form.Item>
        {canAbandonWithoutReplacement && <Form.Item label={t("knowledge.replacementAbandonModeLabel")} required>
          <Radio.Group value={abandonMode} onChange={event => { setAbandonMode(event.target.value); setVerifiedNative(false); setConfirmCleanup(false); }}>
            <Space orientation="vertical">
              <Radio value="no-replacement">{t("knowledge.replacementNotCreatedKeepOriginal")}</Radio>
              <Radio value="delete-replacement">{t("knowledge.replacementCreatedDeleteAndKeepOriginal")}</Radio>
            </Space>
          </Radio.Group>
        </Form.Item>}
        {showUpstreamInput && <Form.Item label={t("knowledge.newDocumentIdIfCreated")} required={abandonDeleteReplacement}
          extra={abandonDeleteReplacement ? t("knowledge.verifyTheReplacementIdOwnershipAnd")
            : t("knowledge.onlyEnterAnIdVerifiedIn")}>
          <Input value={effectiveUpstreamId} readOnly={confirmingDeletion} onChange={event => { setUpstreamId(event.target.value); setVerifiedNative(false); setConfirmCleanup(false); }} placeholder={t("knowledge.doNotGuessOrUseAn")}/>
        </Form.Item>}
        {decision === "abandon" && !confirmingDeletion && (!replacementAbandon || abandonWithoutReplacement || abandonDeleteReplacement) && <Alert type="warning" showIcon
          title={abandonDeleteReplacement ? t("knowledge.deleteVerifiedReplacementAndKeepOriginal")
            : abandonWithoutReplacement ? t("knowledge.keepOriginalWithoutDeletingTitle")
              : t("knowledge.stopPlatformTrackingOnlyUpstreamProcessing")}
          description={abandonDeleteReplacement ? t("knowledge.theServerVerifiesOwnershipStatusAnd")
            : abandonWithoutReplacement ? t("knowledge.keepOriginalWithoutDeletingDescription")
              : additive ? t("knowledge.allCreatedDocumentsAreRetainedNo")
                : t("knowledge.keepCurrentUpstreamStateOngoingProcessing")}/>}
        <Checkbox checked={verifiedNative} onChange={event => setVerifiedNative(event.target.checked)}>
          {t(reviewDeleteHistory ? "knowledge.iCheckedBothDeleteTasksInWeKnora"
            : abandonWithoutReplacement ? "knowledge.iVerifiedNoReplacementCreatedAndOriginalReadable"
              : "knowledge.iVerifiedTheResultInWeknora")}
        </Checkbox>
        {abandonDeleteReplacement && <Checkbox checked={confirmCleanup} onChange={event => setConfirmCleanup(event.target.checked)}>
          {t("knowledge.permanentlyDeleteThisVerifiedReplacementAnd")}
        </Checkbox>}
      </Form>
      {reload.isSuccess && <Typography.Text type="secondary">{t("knowledge.revisionAndTaskStatusUpdatedConfirm")}</Typography.Text>}
    </Space>
  </Modal>;
}
