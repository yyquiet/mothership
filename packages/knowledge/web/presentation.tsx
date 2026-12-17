import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Empty, Space, Spin, Tag, Typography } from "antd";
import { FailureText, WorkDrawer } from "@mothership/ui";
import type { KnowledgeConfiguration, KnowledgeDocument, KnowledgeEntry, KnowledgeServiceStatus, KnowledgeSource } from "../contracts";
import { documentFailure, documentStage, type BatchItem } from "./view";

export type NativeAction = (id?: string) => void;

/** Presents a live subset of native configuration without creating editable platform defaults. */
export function ConfigurationSummary({ configuration }: { configuration: KnowledgeConfiguration }) {
  const t = useT();
  return <Descriptions size="small" column={1} items={[
    { key: "model", label: t("knowledge.embeddingModel"), children: configuration.embeddingModelName ?? (configuration.embeddingModelId ? t("knowledge.modelId", { embeddingModelId: configuration.embeddingModelId }) : "—") },
    { key: "chunk", label: t("knowledge.chunkSizeOverlap"), children: configuration.chunkSize === undefined ? "—" : t("knowledge.chunkDimensions", { chunkSize: configuration.chunkSize, value: configuration.chunkOverlap ?? "—" }) },
    { key: "ocr", label: t("knowledge.ocr"), children: configuration.ocrEnabled === undefined ? "—" : configuration.ocrEnabled ? t("common.enabled") : t("common.notEnabled") },
    { key: "question", label: t("knowledge.questionGeneration"), children: configuration.questionGenerationEnabled === undefined ? "—" : configuration.questionGenerationEnabled ? t("common.enabled") : t("common.notEnabled") },
  ]}/>;
}

/** Distinguishes unreadable counts from an actual empty library. */
export function DocumentCounts({ source }: { source: KnowledgeSource | null }) {
  const t = useT();
  const counts = source?.documents;
  return counts ? <Space size={8} wrap><span>{t("knowledge.ready2")} {counts.ready}</span><span>{t("knowledge.process")} {counts.processing}</span><span>{t("common.failed")} {counts.failed}</span></Space> : <span>—</span>;
}

/** Separates platform policy from upstream service availability. */
export function AccessStatus({ entry }: { entry: KnowledgeEntry }) {
  const t = useT();
  return <Space size={4} wrap>
    <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? t("common.enabled") : t("common.notEnabled")}</Tag>
    {entry.maintenance && <Tag color="warning">{t("knowledge.underMaintenance")}</Tag>}
    {entry.upstreamStatus !== "ready" && <Tag color="error">{entry.upstreamStatus === "missing" ? t("common.upstreamLibraryMissing") : t("common.connectionError")}</Tag>}
  </Space>;
}

/** Uses processing states supplied by the upstream adapter. */
export function DocumentStatus({ document }: { document: KnowledgeDocument }) {
  const t = useT();
  const labels = { ready: t("knowledge.ready"), processing: t("common.processing"), failed: t("knowledge.processingFailed"), deleting: t("knowledge.deleting") };
  const colors = { ready: "success", processing: "processing", failed: "error", deleting: "warning" };
  const stage = documentStage(document.stage);
  const failure = documentFailure(document);
  return <div><Tag color={colors[document.status]}>{labels[document.status]}</Tag>
    {stage && <div className="ms-cell-note">{stage}</div>}
    {failure && <div className="knowledge-item-error"><FailureText failure={failure}/></div>}
  </div>;
}

/** Shows accepted operations separately from errors; acceptance never claims indexing is complete. */
export function BatchResults<T>({ items, successText = translate("knowledge.received") }: { items: BatchItem<T>[]; successText?: string }) {
  const t = useT();
  if (!items.length) return null;
  return <div className="knowledge-batch" aria-live="polite">{items.map(item => <div key={item.id} className="knowledge-batch-item">
    <div className="knowledge-break"><strong>{item.label}</strong></div>
    <Tag color={item.state === "failed" ? "error" : item.state === "succeeded" ? "success" : "default"}>
      {{ queued: t("knowledge.awaitingSubmission"), pending: t("knowledge.submitting"), waiting: t("knowledge.processingVerifyResult"), succeeded: successText, failed: t("common.failed") }[item.state]}</Tag>
    {item.diagnostic ? <Typography.Paragraph type="danger" className="knowledge-break"><FailureText failure={item.diagnostic} summary={item.error}/></Typography.Paragraph>
      : item.error && <Typography.Text type="danger" className="knowledge-break">{item.error}</Typography.Text>}
  </div>)}</div>;
}

/** Exposes only the managed service's non-secret state and real login capability. */
export function ServiceDrawer({ service, error, loading, onClose, onRetry }: {
  service?: KnowledgeServiceStatus; error: Error | null; loading: boolean; onClose: () => void; onRetry: () => void;
}) {
  const t = useT();
  return <WorkDrawer open title={t("knowledge.knowledgeServiceStatus")} onClose={onClose} footer={null}>
    {loading ? <Spin/> : error ? <Alert type="error" showIcon title={<FailureText failure={error}/>} action={<Button onClick={onRetry}>{t("common.retry")}</Button>}/>
      : service ? <Space orientation="vertical" size={20} className="ms-full-width">
        <Alert showIcon type={service.state === "ready" ? "success" : service.state === "unconfigured" ? "info" : "error"}
          title={service.state === "ready" ? t("knowledge.serviceAvailable") : service.state === "unconfigured" ? t("knowledge.knowledgeModuleDisabled") : t("knowledge.cannotConnectToKnowledgeService")}
          description={(service.configured ? t("errors.UPSTREAM_UNAVAILABLE") : t("knowledge.deployAndConfigureTheKnowledgeService2"))}/>
        <Descriptions column={1} items={[
          { key: "version", label: t("common.serviceVersion"), children: `WeKnora ${service.version}` },
          { key: "search", label: t("knowledge.platformSearch"), children: t("knowledge.semanticSearchNoGeneratedAnswers") },
          { key: "sso", label: t("knowledge.signInIntegration"), children: service.sso === "enabled" ? t("knowledge.singleSignOnEnabled") : service.sso === "disabled" ? t("knowledge.singleSignOnNotConfigured") : t("knowledge.singleSignOnStatusUnavailable") },
          { key: "source", label: t("knowledge.settingsAndDocuments"), children: t("knowledge.readLiveFromWeknoraOnlyLinks") },
        ]}/>
        <Alert type={service.sso === "enabled" ? "info" : "warning"} showIcon title={service.sso === "enabled" ? t("knowledge.singleSignOnConfiguredDestinationDepends") : t("knowledge.theAdminPortalMayRequireA")}
          description={service.sso === "enabled" ? t("knowledge.v091OpensTheLibrary")
            : t("knowledge.signInThroughTheAdminPortal")}/>
        <Typography.Paragraph type="secondary">{t("knowledge.weknoraRunsSeparatelyAndManagesDocuments")}</Typography.Paragraph>
      </Space> : <Empty description={t("knowledge.serviceStatusUnavailable")}/>}
  </WorkDrawer>;
}
