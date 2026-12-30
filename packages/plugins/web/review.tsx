import { InspectionNotes } from "./inspection-notes";
import { errorMessage, translate, translatedText, useT } from "@mothership/ui/i18n";
import { newRequestId } from "@mothership/api/client";
import { DependencyWarnings } from "@mothership/publications/web";
import { FailureText, usePermissions } from "@mothership/ui";
import { pluginWarnings, pluginComponentCount } from "./localization";
import { PluginComponentsView, PluginComponentDiff } from "./components";
import { Alert, Button, Descriptions, Empty, Form, Input, Modal, Space, Spin, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { PublicationSummary } from "@mothership/publications/web";
import { TableDateTime, WorkDrawer, usePageLeaveGuard, type BrowserApi } from "@mothership/ui";
import type { PluginDefinition, PluginSubmission } from "../contracts";
import { formatPluginBytes, PluginFileDiff, PluginFiles } from "./files";
import { canReviewSubmission, currentPluginVersion, pluginAdminApi, submissionsPath, type PluginReview } from "./resource";
import { PluginSourceCodeView } from "./source-code";

const submissionStatus = {
  pending: { get text() { return translate("plugins.pendingReview"); }, color: "warning" },
  published: { get text() { return translate("plugins.approvedAndPublished"); }, color: "success" },
  rejected: { get text() { return translate("plugins.rejected"); }, color: "error" },
  withdrawn: { get text() { return translate("common.withdrawn"); }, color: "default" },
};
const dependencyLabels = { skill: "Skill", mcp: "MCP", get agent() { return translate("common.customAgents"); }, get knowledge() { return translate("common.knowledgeBases"); } };

type ReviewAction = "approve" | "reject";
type ReviewAttempt = { action: ReviewAction; operationId: string; reason: string };

const publicationSteps = () => [translate("plugins.verifySubmissionAndResourceRevision"), translate("plugins.saveImmutableRelease"), translate("plugins.updateReleasePointerAndRecordDecision")];

function PublicationProgress({ state }: { state: "pending" | "completed" | "no-receipt" }) {
  const t = useT();
  // The API reports a single transaction result, so none of its steps has an independent status.
  return <section aria-label={t("plugins.publicationProcess")} aria-live="polite" className="ms-resource-reference">
    <div role="status">{state === "pending" ? <Space><Spin size="small"/>{t("plugins.processingPleaseWait")}</Space>
      : state === "completed" ? <Typography.Text strong>{t("plugins.publicationComplete")}</Typography.Text>
        : <Typography.Text strong>{t("plugins.successfulPublicationUnconfirmed")}</Typography.Text>}</div>
    <ol className="plugin-publish-steps">
      {publicationSteps().map(step => <li key={step}><Space wrap size={8}>{step}
        {state === "completed" && <Tag color="success">{t("common.completed")}</Tag>}</Space></li>)}
    </ol>
  </section>;
}

function ReviewOverview({ submission }: { submission: PluginSubmission }) {
  const t = useT();
  const { description, dshRange, size, sha256 } = submission.definition;
  return <Space orientation="vertical" size={16} className="ms-full-width">
    {submission.status === "pending" ? !submission.dependencyFailure && <Alert type="success" showIcon title={t("plugins.entireBundlePassedDistributionChecks")}
      description={t("plugins.componentsPackageDependenciesAndNotesAre", { value: pluginComponentCount(submission.definition.components) })}/>
      : <Alert type={submission.status === "published" ? "success" : "info"} showIcon
        title={t("plugins.submissionStatus", { text: submissionStatus[submission.status].text })}
        description={submission.status === "published" ? t("plugins.reviewSavedSeeTheVersionIn")
          : t("plugins.submissionClosedFrozenContentIsStill")}/>}
    <Descriptions column={1} items={[
      { key: "package", label: t("plugins.nativePackageName"), children: <Typography.Text code>{submission.packageName}</Typography.Text> },
      { key: "components", label: t("plugins.componentSummary"), children: submission.definition.components
        ? submission.definition.components.items.map(row => row.name).join(translate("common.listSeparator")) || (submission.definition.components.complete ? t("plugins.configurationOnly2") : t("plugins.incompleteInventory"))
        : t("plugins.legacyVersionWithoutComponentInventory") },
      { key: "description", label: t("plugins.pluginDescription"), children: <span className="plugin-multiline">{description || "—"}</span> },
      { key: "notes", label: t("common.releaseNotes"), children: <span className="plugin-multiline">{submission.notes}</span> },
      { key: "dsh", label: submission.definition.dshRangeInferred ? t("plugins.inspectionTarget") : t("plugins.compatibility"), children: `DSH ${dshRange}` },
      { key: "size", label: t("plugins.packageSize"), children: formatPluginBytes(size) },
      { key: "digest", label: t("plugins.artifactDigest"), children: <Typography.Text code>sha256: {sha256}</Typography.Text> },
      { key: "submitted", label: t("plugins.submitted"), children: <TableDateTime value={submission.submittedAt}/> },
      { key: "submission", label: t("plugins.submissionId"), children: <Typography.Text code>{submission.id}</Typography.Text> },
    ]}/>
  </Space>;
}

function PluginDependencies({ definition }: { definition: PluginDefinition }) {
  const t = useT();
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <Descriptions column={1} items={[
      { key: "dsh", label: definition.dshRangeInferred ? t("plugins.inspectionTarget") : t("plugins.dshCompatibility"), children: <Typography.Text code>{definition.dshRange}</Typography.Text> },
      { key: "check", label: t("plugins.packageCheck"), children: <Tag color="success">{t("plugins.entryRuntimeDependencyAndInstallScript")}</Tag> },
    ]}/>
    <section aria-label={t("plugins.bundledDependencies")}>
      <Typography.Title level={5}>{t("plugins.bundledDependencies")}</Typography.Title>
      {definition.bundledDependencies.length ? <div className="ms-resource-references">{definition.bundledDependencies.map(item =>
        <div className="ms-resource-reference" key={`${item.name}@${item.version}`}>
          <Typography.Text strong>{item.name} {item.version}</Typography.Text>
          <div className="ms-cell-note">{t("plugins.license")} {item.license ?? t("plugins.undeclared")}</div>
          <Typography.Text code>sha256: {item.sha256}</Typography.Text>
        </div>)}</div> : <Typography.Text type="secondary">{t("plugins.noBundledDependencies")}</Typography.Text>}
    </section>
    <section aria-label={t("plugins.pinnedEnterpriseResources")}>
      <Typography.Title level={5}>{t("plugins.pinnedEnterpriseResources")}</Typography.Title>
      {definition.dependencies.length ? <div className="ms-resource-references">{definition.dependencies.map(item =>
        <div className="ms-resource-reference" key={`${item.kind}:${item.resourceId}:${item.versionId}`}>
          <Tag>{dependencyLabels[item.kind]}</Tag>
          <div className="ms-cell-note">{t("plugins.resourceId")} {item.resourceId}</div>
          <div className="ms-cell-note">{t("plugins.versionId")} {item.versionId}</div>
        </div>)}</div> : <Typography.Text type="secondary">{t("plugins.noPinnedResourceReferences")}</Typography.Text>}
    </section>
    <Alert type="info" showIcon title={t("plugins.enterpriseResourcesRequireSeparateGrants")}
      description={t("plugins.pinnedVersionsAndAccessAreChecked")}/>
  </Space>;
}

function ReviewTabs({ api, review, author, organization }: {
  api: BrowserApi; review: PluginReview; author: string; organization: string;
}) {
  const t = useT();
  const [tab, setTab] = useState("overview");
  const [path, setPath] = useState<string>();
  const { submission, entry } = review;
  const { definition } = submission;
  const previous = entry ? currentPluginVersion(entry) : undefined;
  const status = submissionStatus[submission.status];
  return <>
    <div className="plugin-review-heading">
      <div className="plugin-review-title"><Typography.Title level={4}>{submission.name}</Typography.Title><Tag color={status.color}>{status.text}</Tag></div>
      <Typography.Text type="secondary" className="plugin-break plugin-mono">{submission.packageName}</Typography.Text>
      <div className="ms-resource-columns">
        <div className="ms-resource-reference"><small className="ms-cell-note">{t("plugins.submittedVersion")}</small>
          <Space wrap><strong>v{submission.packageVersion}</strong><span>· {pluginComponentCount(definition.components)}{t("plugins.components2")}</span></Space>
        </div>
        <div className="ms-resource-reference"><small className="ms-cell-note">{t("plugins.authorAndSource")}</small>
          <strong>{author}</strong><div>{organization} {t("plugins.managedDsh")}</div>
        </div>
      </div>
    </div>
    <InspectionNotes definition={definition}/>
    {submission.status === "rejected" && <Alert type="warning" showIcon title={t("plugins.reasonForRejection")} description={submission.reason}/>}
    <Tabs activeKey={tab} onChange={setTab} destroyOnHidden items={[
      { key: "overview", label: t("common.overview"), children: <ReviewOverview submission={submission}/> },
      { key: "components", label: t("plugins.includedComponents", { value: pluginComponentCount(definition.components) }), children: <Space orientation="vertical" size={16} className="ms-full-width">
        <PluginComponentsView definition={definition} onFile={file => { setPath(file); setTab("files"); }}/>
        <Alert type="info" showIcon title={t("plugins.distributionChecksPassedReviewRequired")} description={t("plugins.rowsShowFrozenDeclarationsReviewAnd")}/>
      </Space> },
      { key: "diff", label: t("plugins.versionChanges2"), children: <Space orientation="vertical" className="ms-full-width">
        <Typography.Text type="secondary">{previous ? t("plugins.compareComponentsAndFilesWithCurrent", { packageVersion: previous.definition.packageVersion }) : t("plugins.firstReleaseIncludesTheFollowingContent")}</Typography.Text>
        <PluginComponentDiff previous={previous ? previous.definition.components : { complete: true, items: [] }} next={definition.components}/>
        <Typography.Title level={5}>{t("plugins.packageFileChanges")}</Typography.Title>
        <PluginFileDiff api={api} previous={previous ? { target: { resourceId: previous.resourceId, versionId: previous.id },
          files: previous.definition.files } : undefined} next={{ target: { submissionId: submission.id }, files: definition.files }}/>
      </Space> },
      { key: "files", label: t("plugins.packageFiles"), children: <PluginFiles api={api} files={definition.files} target={{ submissionId: submission.id }}
        packageVersion={submission.packageVersion} path={path} onSelect={setPath}/> },
      { key: "dependencies", label: t("plugins.dependenciesAndCompatibility"), children: <PluginDependencies definition={definition}/> },
      { key: "source-code", label: t("plugins.sourceProvenance"), children: <PluginSourceCodeView sources={submission.sourceCode}/> },
    ]}/>
  </>;
}

function reviewConflict(error: unknown) {
  return error instanceof Error && "status" in error && error.status === 409;
}

function resultUnknown(error: Error) {
  return !("status" in error) || typeof error.status !== "number" || error.status >= 500;
}

/** Reviews the exact submission and current resource revision, preserving failed attempts until explicit re-review. */
export function PluginReviewDrawer({ api, id, authorName, organizationName, onClose, onChanged, onPublished }: {
  api: BrowserApi; id: string; authorName: (id: string) => string; organizationName: (id: string) => string;
  onClose: () => void; onChanged: () => Promise<void>; onPublished: () => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const plugins = pluginAdminApi(api);
  const snapshot = useQuery({ queryKey: [submissionsPath, id, "review"], queryFn: ({ signal }) => plugins.review(id, signal),
    refetchOnMount: "always", refetchOnWindowFocus: false, refetchOnReconnect: false, gcTime: 0 });
  const [decision, setDecision] = useState<ReviewAction>();
  const [conflict, setConflict] = useState(false);
  const [rereading, setRereading] = useState(false);
  const [reason, setReason] = useState("");
  const [form] = Form.useForm<{ reason: string }>();
  const attempt = useRef<ReviewAttempt | null>(null);
  const submitting = useRef(false);
  const { requestLeave } = usePageLeaveGuard();
  const reading = snapshot.isFetching || rereading;
  const review = snapshot.isSuccess && !reading ? snapshot.data : undefined;
  const mutation = useMutation({
    mutationFn: async ({ input, reviewed }: { input: ReviewAttempt; reviewed: PluginReview }) => input.action === "approve"
      ? plugins.approve(reviewed, input.operationId) : plugins.reject(reviewed.submission, input.reason, input.operationId),
    onError: error => { if (reviewConflict(error)) setConflict(true); },
    onSuccess: () => { void onChanged(); },
  });
  const pending = mutation.isPending;
  const completed = mutation.isSuccess;
  const approvalUnconfirmed = decision === "approve" && mutation.error && resultUnknown(mutation.error);
  const permitted = (action: ReviewAction) => !!review && !conflict && !completed && canReviewSubmission(review.submission, action);
  const first = review?.entry === null;
  const release = review?.entry ? currentPluginVersion(review.entry) : undefined;

  function submit(rejectionReason = "") {
    if (!decision || !review || !permitted(decision) || submitting.current) return;
    const normalizedReason = rejectionReason.trim();
    if (attempt.current?.action !== decision || attempt.current.reason !== normalizedReason) {
      attempt.current = { action: decision, reason: normalizedReason, operationId: newRequestId() };
    }
    submitting.current = true;
    void mutation.mutateAsync({ input: attempt.current, reviewed: review }).catch(() => undefined)
      .finally(() => { submitting.current = false; });
  }

  async function cancel() {
    if (submitting.current) return;
    if (completed) {
      if (decision === "approve") onPublished();
      else onClose();
      return;
    }
    if (reason && !(await requestLeave({ content: translatedText("plugins.closingDiscardsTheUnsavedRejectionReason"), okText: translatedText("common.discardChanges") }))) return;
    setReason("");
    if (decision === "reject") form.resetFields();
    setDecision(undefined);
    mutation.reset();
  }

  async function reviewAgain() {
    if (submitting.current || reading || (reason && !(await requestLeave({ content: translatedText("plugins.reviewAgainToConfirmYourDecision"), okText: translatedText("plugins.discardReasonAndReviewAgain") })))) return;
    setRereading(true);
    attempt.current = null;
    mutation.reset();
    if (decision === "reject") form.resetFields();
    setReason("");
    setDecision(undefined);
    try {
      const refreshed = await snapshot.refetch();
      if (refreshed.isSuccess) {
        await onChanged();
        setConflict(false);
      }
    } finally {
      setRereading(false);
    }
  }

  return <>
    <WorkDrawer open title={t("plugins.reviewSubmission")} size={900} className="plugin-break" onClose={onClose} submitting={pending}
      dirty={Boolean(reason) && !completed} keyboard={!decision} mask={{ closable: !decision }}
      footer={close => review?.submission.status === "pending" ? <>
        <Button danger disabled={!permitted("reject") || !!decision} onClick={() => setDecision("reject")}>{t("plugins.reject")}</Button>
        {permissions["plugin.publish"] && <Button type="primary" disabled={!permitted("approve") || !!decision} onClick={() => setDecision("approve")}>{t("plugins.approveAndPublish")}</Button>}
      </> : <Button onClick={close} disabled={!!decision}>{t("common.close")}</Button>}>
      {reading ? <Spin aria-label={t("plugins.loadSubmissionsAndReleases")}/> : snapshot.isError ? <Alert type="error" showIcon title={t("plugins.couldNotLoadSubmission")}
        description={<FailureText failure={snapshot.error}/>} action={<Button onClick={() => void reviewAgain()}>{t("common.retry")}</Button>}/>
        : !review ? <Empty description={t("plugins.nothingToReview")}/> : <>
          {conflict && !decision && <Alert type="warning" showIcon title={t("plugins.reviewContentChanged")}
            description={t("plugins.reloadTheSubmissionAndCurrentRelease")} action={<Button onClick={() => void reviewAgain()}>{t("plugins.reviewAgain")}</Button>}/>}
          {review.submission.dependencyFailure && <Alert type="error" showIcon title={
            <FailureText failure={{ ...review.submission.dependencyFailure, requestId: review.requestId }}/>}
            action={<Button disabled={!!decision} onClick={() => void reviewAgain()}>{t("plugins.reviewAgain")}</Button>}/>}
          <ReviewTabs key={`${review.submission.revision}:${review.entry?.revision ?? "first"}`} api={api} review={review}
            author={authorName(review.submission.authorId)} organization={organizationName(review.submission.source.organizationId)}/>
        </>}
    </WorkDrawer>
    {decision && review && <Modal open className="plugin-review-modal plugin-break" width={560}
      title={completed ? t("plugins.reviewResult") : decision === "approve" ? t("plugins.approveAndPublish") : t("plugins.rejectThisVersion")}
      closable={!pending} keyboard={!pending} mask={{ closable: !pending }} onCancel={() => void cancel()}
      footer={completed ? <Button type="primary" onClick={() => void cancel()}>{decision === "approve" ? t("plugins.backToPlugins") : t("common.close")}</Button>
        : conflict ? <><Button onClick={() => void cancel()}>{t("common.cancel")}</Button><Button type="primary" onClick={() => void reviewAgain()}>{t("plugins.reviewAgain")}</Button></>
        : undefined}
      okText={mutation.error ? t("common.retry") : decision === "approve" ? t("common.publish") : t("plugins.confirmRejection")} cancelText={t("common.cancel")} confirmLoading={pending}
      cancelButtonProps={{ disabled: pending }} okButtonProps={{ danger: decision === "reject", disabled: !permitted(decision) }}
      onOk={() => decision === "reject" ? form.submit() : submit()}>
      <Space orientation="vertical" size={16} className="ms-full-width">
        {decision === "approve" && !completed &&
          <Typography.Text>{t("common.publish2")} {review.submission.name} v{review.submission.packageVersion}{t("plugins.theDecisionAppliesToTheFrozen")}{review.submission.definition.components?.complete ? t("plugins.componentCount2", { count: review.submission.definition.components.items.length }) : t("plugins.allPackageDeclarations")}{t("common.fullStop")}</Typography.Text>}
        {decision === "approve" && (pending || completed || mutation.error) &&
          <PublicationProgress state={completed ? "completed" : pending ? "pending" : "no-receipt"}/>}
        {completed ? <Alert type="success" showIcon
          title={decision === "approve" ? t("plugins.approvedAndPublishedV", { packageVersion: review.submission.packageVersion }) : t("plugins.vRejected", { packageVersion: review.submission.packageVersion })}
          description={decision === "reject" ? t("plugins.theAuthorCanReadTheReason") : first
            ? t("plugins.firstReleasesStartDisabledWithNo") : t("plugins.existingGrantsAndActivationAreKept")}/>
          : decision === "approve" ? !pending && !mutation.error &&
            <><DependencyWarnings warnings={pluginWarnings(review.submission)}/>
            <PublicationSummary api={api} organizationIds={review.entry ? review.entry.organizationIds : []} userIds={review.entry?.userIds}
              checks={t("plugins.packageStructureEntryAndBundledDependencies")}
              availability={!review.entry?.enabled ? t("common.resourceStaysDisabledEnableAndGrant") : review.entry.organizationIds?.length === 0 && !review.entry.userIds?.length
                ? t("plugins.enabledWithoutAccessGrants") : t("plugins.keepCurrentGrantsAndActivationPinned")}
              impact={release ? t("plugins.switchFromVToVPrevious", { packageVersion: release.definition.packageVersion, packageVersion2: review.submission.packageVersion })
                : t("plugins.createTheFirstReleaseGrantAccess")}/></>
          : <>
            <Typography.Text>{t("plugins.reject")} {review.submission.name} v{review.submission.packageVersion}{t("plugins.previousReleasesAreRetainedTheAuthor")}</Typography.Text>
            <Form form={form} layout="vertical" disabled={pending} onFinish={values => submit(values.reason)}
              onValuesChange={(_, values) => setReason(values.reason ?? "")}>
              <Form.Item name="reason" label={t("plugins.reasonForRejection")} rules={[{ required: true, whitespace: true, message: translatedText("plugins.enterAReasonForRejection") }]}
                extra={t("plugins.upTo2000Characters")}>
                <Input.TextArea rows={4} count={{ max: 2000, strategy: value => Array.from(value).length,
                  exceedFormatter: value => Array.from(value).slice(0, 2000).join("") }} placeholder={t("plugins.eGPleaseDocumentHowThe")}/>
              </Form.Item>
            </Form>
          </>}
        {pending && decision === "reject" && <div role="status"><Space><Spin size="small"/>{t("plugins.savingReview")}</Space></div>}
        {mutation.error && <Alert type={conflict ? "warning" : "error"} showIcon
          title={conflict ? t("plugins.reviewContentChanged") : approvalUnconfirmed ? t("plugins.publicationUnconfirmed") : t("plugins.reviewIncomplete")}
          description={<FailureText failure={mutation.error} summary={conflict ? t("plugins.reviewTheSubmissionAndCurrentRelease") : approvalUnconfirmed
            ? t("plugins.retryResult", { message: errorMessage(mutation.error) }) : undefined}/>}/>}
      </Space>
    </Modal>}
  </>;
}
