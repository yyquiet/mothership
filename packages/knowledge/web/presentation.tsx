import { Alert, Button, Descriptions, Empty, Space, Spin, Tag, Typography } from "antd";
import { WorkDrawer } from "@mothership/ui";
import type { KnowledgeConfiguration, KnowledgeDocument, KnowledgeEntry, KnowledgeServiceStatus, KnowledgeSource } from "../contracts";
import type { BatchItem } from "./view";

export type NativeAction = (id?: string) => void;

/** Presents a live subset of native configuration without creating editable platform defaults. */
export function ConfigurationSummary({ configuration }: { configuration: KnowledgeConfiguration }) {
  return <Descriptions size="small" column={1} items={[
    { key: "model", label: "Embedding 模型", children: configuration.embeddingModelName ?? (configuration.embeddingModelId ? `模型 ID：${configuration.embeddingModelId}` : "—") },
    { key: "chunk", label: "分块大小 / 重叠", children: configuration.chunkSize === undefined ? "—" : `${configuration.chunkSize} / ${configuration.chunkOverlap ?? "—"} 字符` },
    { key: "ocr", label: "文字识别", children: configuration.ocrEnabled === undefined ? "—" : configuration.ocrEnabled ? "已启用" : "未启用" },
    { key: "question", label: "问题生成", children: configuration.questionGenerationEnabled === undefined ? "—" : configuration.questionGenerationEnabled ? "已启用" : "未启用" },
  ]}/>;
}

/** Distinguishes unreadable counts from an actual empty library. */
export function DocumentCounts({ source }: { source: KnowledgeSource | null }) {
  const counts = source?.documents;
  return counts ? <Space size={8} wrap><span>就绪 {counts.ready}</span><span>处理 {counts.processing}</span><span>失败 {counts.failed}</span></Space> : <span>—</span>;
}

/** Separates platform policy from upstream service availability. */
export function AccessStatus({ entry }: { entry: KnowledgeEntry }) {
  return <Space size={4} wrap>
    <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? "已启用" : "未启用"}</Tag>
    {entry.maintenance && <Tag color="warning">维护中</Tag>}
    {entry.upstreamStatus !== "ready" && <Tag color="error">{entry.upstreamStatus === "missing" ? "上游库不存在" : "连接异常"}</Tag>}
  </Space>;
}

/** Uses processing states supplied by the upstream adapter. */
export function DocumentStatus({ document }: { document: KnowledgeDocument }) {
  const labels = { ready: "已就绪", processing: "处理中", failed: "处理失败", deleting: "删除中" };
  const colors = { ready: "success", processing: "processing", failed: "error", deleting: "warning" };
  return <div><Tag color={colors[document.status]}>{labels[document.status]}</Tag>
    {document.stage && <div className="ms-cell-note">{document.stage}</div>}
    {document.error && <div className="knowledge-item-error">{document.error}</div>}
  </div>;
}

/** Shows accepted operations separately from errors; acceptance never claims indexing is complete. */
export function BatchResults<T>({ items, successText = "已接收" }: { items: BatchItem<T>[]; successText?: string }) {
  if (!items.length) return null;
  return <div className="knowledge-batch" aria-live="polite">{items.map(item => <div key={item.id} className="knowledge-batch-item">
    <div className="knowledge-break"><strong>{item.label}</strong></div>
    <Tag color={item.state === "failed" ? "error" : item.state === "succeeded" ? "success" : "default"}>
      {{ queued: "待提交", pending: "提交中", waiting: "处理中 · 待核实", succeeded: successText, failed: "失败" }[item.state]}</Tag>
    {item.error && <Typography.Text type="danger" className="knowledge-break">{item.error}</Typography.Text>}
  </div>)}</div>;
}

/** Exposes only the managed service's non-secret state and real login capability. */
export function ServiceDrawer({ service, error, loading, onClose, onRetry }: {
  service?: KnowledgeServiceStatus; error: Error | null; loading: boolean; onClose: () => void; onRetry: () => void;
}) {
  return <WorkDrawer open title="知识库服务状态" onClose={onClose} footer={null}>
    {loading ? <Spin/> : error ? <Alert type="error" showIcon title={error.message} action={<Button onClick={onRetry}>重试</Button>}/>
      : service ? <Space orientation="vertical" size={20} className="ms-full-width">
        <Alert showIcon type={service.state === "ready" ? "success" : service.state === "unconfigured" ? "info" : "error"}
          title={service.state === "ready" ? "服务可用" : service.state === "unconfigured" ? "知识库模块未启用" : "无法连接知识库服务"}
          description={service.message ?? (service.configured ? undefined : "请在独立知识库服务部署并配置后启用此模块。主平台其他功能可继续使用。")}/>
        <Descriptions column={1} items={[
          { key: "version", label: "服务版本", children: `WeKnora ${service.version}` },
          { key: "search", label: "平台检索", children: "语义检索 · 不生成回答" },
          { key: "sso", label: "登录衔接", children: service.sso === "enabled" ? "已启用单点登录" : service.sso === "disabled" ? "单点登录尚未配置" : "单点登录状态不可用" },
          { key: "source", label: "配置与资料", children: "实时读取 WeKnora；平台只保存关联与访问权限。" },
        ]}/>
        <Alert type={service.sso === "enabled" ? "info" : "warning"} showIcon title={service.sso === "enabled" ? "单点登录已配置，原生落点仍受版本限制" : "原生后台可能需要另行登录"}
          description={service.sso === "enabled" ? "v0.9.1 登录回调进入原生知识库列表，可能需要再选择目标库。首次账号需由管理员在原生后台加入托管工作空间。"
            : "可以打开原生后台，按其登录流程进入；API 连接成功不代表浏览器已有登录会话。原页面与输入会保留。"}/>
        <Typography.Paragraph type="secondary">WeKnora 独立部署，负责资料、索引和高级配置。成员通过 DSH 获得只读检索权限，不进入管理后台。</Typography.Paragraph>
      </Space> : <Empty description="服务状态不可用"/>}
  </WorkDrawer>;
}
