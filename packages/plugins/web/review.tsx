import { newRequestId } from "@mothership/api/client";
import { DependencyWarnings } from "@mothership/publications/web";
import { usePermissions } from "@mothership/ui";
import { pluginComponentCount } from "../components";
import { PluginComponentsView, PluginComponentDiff } from "./components";
import { Alert, Button, Descriptions, Empty, Form, Input, Modal, Space, Spin, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { PublicationSummary } from "@mothership/publications/web";
import { TableDateTime, WorkDrawer, usePageLeaveGuard, type BrowserApi } from "@mothership/ui";
import type { PluginDefinition, PluginSubmission } from "../contracts";
import { formatPluginBytes, PluginFileDiff, PluginFiles } from "./files";
import { currentPluginVersion, pluginAdminApi, submissionsPath, type PluginReview } from "./resource";
import { PluginSourceCodeView } from "./source-code";

const submissionStatus = {
  pending: { text: "待审核", color: "warning" },
  published: { text: "已审核发布", color: "success" },
  rejected: { text: "已驳回", color: "error" },
  withdrawn: { text: "已撤回", color: "default" },
};
const dependencyLabels = { skill: "Skill", mcp: "MCP", agent: "定制 Agent", knowledge: "知识库" };

type ReviewAction = "approve" | "reject";
type ReviewAttempt = { action: ReviewAction; operationId: string; reason: string };

const publicationSteps = ["复核待审内容与资源修订", "保存不可变发布版本", "更新发布指针并记录审核结果"];

function PublicationProgress({ state }: { state: "pending" | "completed" | "no-receipt" }) {
  // The API reports a single transaction result, so none of its steps has an independent status.
  return <section aria-label="发布流程" aria-live="polite" className="ms-resource-reference">
    <div role="status">{state === "pending" ? <Space><Spin size="small"/>正在处理，请勿重复操作</Space>
      : state === "completed" ? <Typography.Text strong>发布流程已完成</Typography.Text>
        : <Typography.Text strong>未取得成功发布回执</Typography.Text>}</div>
    <ol className="plugin-publish-steps">
      {publicationSteps.map(step => <li key={step}><Space wrap size={8}>{step}
        {state === "completed" && <Tag color="success">已完成</Tag>}</Space></li>)}
    </ol>
  </section>;
}

function ReviewOverview({ submission }: { submission: PluginSubmission }) {
  const { description, dshRange, size, sha256 } = submission.definition;
  return <Space orientation="vertical" size={16} className="ms-full-width">
    {submission.status === "pending" ? <Alert type="success" showIcon title="完整 Bundle 已通过平台分发检查"
      description={`包含组件：${pluginComponentCount(submission.definition.components)}。包、依赖和说明已冻结，等待人工审阅；检查通过不代表业务功能正常或人工审核通过。`}/>
      : <Alert type={submission.status === "published" ? "success" : "info"} showIcon
        title={`投稿${submissionStatus[submission.status].text}`}
        description={submission.status === "published" ? "审核结论已保存，可在已发布插件中查看版本。"
          : "本次投稿已结束，冻结内容仍可查看。"}/>}
    <Descriptions column={1} items={[
      { key: "package", label: "原生包名", children: <Typography.Text code>{submission.packageName}</Typography.Text> },
      { key: "components", label: "组件摘要", children: submission.definition.components
        ? submission.definition.components.items.map(row => row.name).join("、") || (submission.definition.components.complete ? "仅含配置声明" : "组件信息不完整")
        : "此历史版本未记录组件信息" },
      { key: "description", label: "插件说明", children: <span className="plugin-multiline">{description || "—"}</span> },
      { key: "notes", label: "更新说明", children: <span className="plugin-multiline">{submission.notes}</span> },
      { key: "dsh", label: "兼容范围", children: `DSH ${dshRange}` },
      { key: "size", label: "包大小", children: formatPluginBytes(size) },
      { key: "digest", label: "制品摘要", children: <Typography.Text code>sha256: {sha256}</Typography.Text> },
      { key: "submitted", label: "投稿时间", children: <TableDateTime value={submission.submittedAt}/> },
      { key: "submission", label: "投稿编号", children: <Typography.Text code>{submission.id}</Typography.Text> },
    ]}/>
  </Space>;
}

function PluginDependencies({ definition }: { definition: PluginDefinition }) {
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <Descriptions column={1} items={[
      { key: "dsh", label: "DSH 兼容范围", children: <Typography.Text code>{definition.dshRange}</Typography.Text> },
      { key: "check", label: "包检查", children: <Tag color="success">入口、运行依赖及安装脚本检查通过</Tag> },
    ]}/>
    <section aria-label="随包依赖">
      <Typography.Title level={5}>随包依赖</Typography.Title>
      {definition.bundledDependencies.length ? <div className="ms-resource-references">{definition.bundledDependencies.map(item =>
        <div className="ms-resource-reference" key={`${item.name}@${item.version}`}>
          <Typography.Text strong>{item.name} {item.version}</Typography.Text>
          <div className="ms-cell-note">许可证 · {item.license ?? "未声明"}</div>
          <Typography.Text code>sha256: {item.sha256}</Typography.Text>
        </div>)}</div> : <Typography.Text type="secondary">无随包依赖。</Typography.Text>}
    </section>
    <section aria-label="固定企业资源">
      <Typography.Title level={5}>固定企业资源</Typography.Title>
      {definition.dependencies.length ? <div className="ms-resource-references">{definition.dependencies.map(item =>
        <div className="ms-resource-reference" key={`${item.kind}:${item.resourceId}:${item.versionId}`}>
          <Tag>{dependencyLabels[item.kind]}</Tag>
          <div className="ms-cell-note">资源 ID · {item.resourceId}</div>
          <div className="ms-cell-note">版本 ID · {item.versionId}</div>
        </div>)}</div> : <Typography.Text type="secondary">无固定企业资源引用。</Typography.Text>}
    </section>
    <Alert type="info" showIcon title="企业资源引用沿用独立授权"
      description="发布、安装和使用时，平台会检查每个固定依赖的版本及授权。授权范围不足时仍可发布，使用时须满足全部依赖授权。"/>
  </Space>;
}

function ReviewTabs({ api, review, author, organization }: {
  api: BrowserApi; review: PluginReview; author: string; organization: string;
}) {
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
        <div className="ms-resource-reference"><small className="ms-cell-note">投稿版本</small>
          <Space wrap><strong>v{submission.packageVersion}</strong><span>· {pluginComponentCount(definition.components)}组件</span></Space>
        </div>
        <div className="ms-resource-reference"><small className="ms-cell-note">作者与来源</small>
          <strong>{author}</strong><div>{organization} · 托管 DSH</div>
        </div>
      </div>
    </div>
    {submission.status === "rejected" && <Alert type="warning" showIcon title="驳回原因" description={submission.reason}/>}
    <Tabs activeKey={tab} onChange={setTab} destroyOnHidden items={[
      { key: "overview", label: "概览", children: <ReviewOverview submission={submission}/> },
      { key: "components", label: `包含组件 ${pluginComponentCount(definition.components)}`, children: <Space orientation="vertical" size={16} className="ms-full-width">
        <PluginComponentsView definition={definition} onFile={file => { setPath(file); setTab("files"); }}/>
        <Alert type="info" showIcon title="分发检查通过，仍需人工审阅" description="组件行展示冻结声明。本版本按整个 Bundle 一次审核，不逐组件部分发布。"/>
      </Space> },
      { key: "diff", label: "版本差异", children: <Space orientation="vertical" className="ms-full-width">
        <Typography.Text type="secondary">{previous ? `与当前发布 v${previous.definition.packageVersion} 比较组件与包内文件。` : "首次发布，以下内容随首版一同交付。"}</Typography.Text>
        <PluginComponentDiff previous={previous ? previous.definition.components : { complete: true, items: [] }} next={definition.components}/>
        <Typography.Title level={5}>包内文件差异</Typography.Title>
        <PluginFileDiff api={api} previous={previous ? { target: { resourceId: previous.resourceId, versionId: previous.id },
          files: previous.definition.files } : undefined} next={{ target: { submissionId: submission.id }, files: definition.files }}/>
      </Space> },
      { key: "files", label: "包内文件", children: <PluginFiles api={api} files={definition.files} target={{ submissionId: submission.id }}
        packageVersion={submission.packageVersion} path={path} onSelect={setPath}/> },
      { key: "dependencies", label: "依赖与兼容", children: <PluginDependencies definition={definition}/> },
      { key: "source-code", label: "源码来源", children: <PluginSourceCodeView sources={submission.sourceCode}/> },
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
  const permitted = review?.submission.status === "pending" && !conflict && !completed;
  const first = review?.entry === null;
  const release = review?.entry ? currentPluginVersion(review.entry) : undefined;

  function submit(rejectionReason = "") {
    if (!decision || !review || !permitted || submitting.current) return;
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
    if (reason && !(await requestLeave({ content: "关闭后，本次尚未保存的驳回原因将丢失。", okText: "放弃修改" }))) return;
    setReason("");
    if (decision === "reject") form.resetFields();
    setDecision(undefined);
    mutation.reset();
  }

  async function reviewAgain() {
    if (submitting.current || reading || (reason && !(await requestLeave({ content: "重新审阅后，需要重新确认本次决定。", okText: "放弃原因并重新审阅" })))) return;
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
    <WorkDrawer open title="审阅投稿" size={900} className="plugin-break" onClose={onClose} submitting={pending}
      dirty={Boolean(reason) && !completed} keyboard={!decision} mask={{ closable: !decision }}
      footer={close => review?.submission.status === "pending" ? <>
        <Button danger disabled={!permitted || !!decision} onClick={() => setDecision("reject")}>驳回</Button>
        {permissions["plugin.publish"] && <Button type="primary" disabled={!permitted || !!decision} onClick={() => setDecision("approve")}>审核通过并发布</Button>}
      </> : <Button onClick={close} disabled={!!decision}>关闭</Button>}>
      {reading ? <Spin aria-label="读取投稿和发布列表"/> : snapshot.isError ? <Alert type="error" showIcon title="投稿读取失败"
        description={snapshot.error.message} action={<Button onClick={() => void reviewAgain()}>重试</Button>}/>
        : !review ? <Empty description="暂无可审阅内容"/> : <>
          {conflict && !decision && <Alert type="warning" showIcon title="审核内容已变化"
            description="请重新读取投稿和当前发布，再决定是否提交。" action={<Button onClick={() => void reviewAgain()}>重新审阅</Button>}/>}
          <ReviewTabs key={`${review.submission.revision}:${review.entry?.revision ?? "first"}`} api={api} review={review}
            author={authorName(review.submission.authorId)} organization={organizationName(review.submission.source.organizationId)}/>
        </>}
    </WorkDrawer>
    {decision && review && <Modal open className="plugin-review-modal plugin-break" width={560}
      title={completed ? "审核结果" : decision === "approve" ? "审核通过并发布" : "驳回此版本"}
      closable={!pending} keyboard={!pending} mask={{ closable: !pending }} onCancel={() => void cancel()}
      footer={completed ? <Button type="primary" onClick={() => void cancel()}>{decision === "approve" ? "返回插件管理" : "关闭"}</Button>
        : conflict ? <><Button onClick={() => void cancel()}>取消</Button><Button type="primary" onClick={() => void reviewAgain()}>重新审阅</Button></>
        : undefined}
      okText={mutation.error ? "重试" : decision === "approve" ? "确认发布" : "确认驳回"} cancelText="取消" confirmLoading={pending}
      cancelButtonProps={{ disabled: pending }} okButtonProps={{ danger: decision === "reject", disabled: !permitted }}
      onOk={() => decision === "reject" ? form.submit() : submit()}>
      <Space orientation="vertical" size={16} className="ms-full-width">
        {decision === "approve" && !completed &&
          <Typography.Text>发布 {review.submission.name} v{review.submission.packageVersion}，审核结论绑定当前冻结制品，包含{review.submission.definition.components?.complete ? ` ${review.submission.definition.components.items.length} 个组件` : "全部包内声明"}。</Typography.Text>}
        {decision === "approve" && (pending || completed || mutation.error) &&
          <PublicationProgress state={completed ? "completed" : pending ? "pending" : "no-receipt"}/>}
        {completed ? <Alert type="success" showIcon
          title={decision === "approve" ? `已审核发布 v${review.submission.packageVersion}` : `v${review.submission.packageVersion} 已驳回`}
          description={decision === "reject" ? "投稿作者可查看驳回原因并重新投稿。" : first
            ? "首版默认未授权且停用。请分别设置使用授权和启用。" : "使用授权与启停状态保持原值，成员可以主动更新。"}/>
          : decision === "approve" ? !pending && !mutation.error &&
            <><DependencyWarnings warnings={review.submission.dependencyWarnings}/>
            <PublicationSummary api={api} organizationIds={review.entry ? review.entry.organizationIds : []} userIds={review.entry?.userIds}
              checks="包结构、入口和随包依赖检查通过。"
              availability={!review.entry?.enabled ? "资源保持停用；发布不会自动启用或授权。" : review.entry.organizationIds?.length === 0 && !review.entry.userIds?.length
                ? "资源已启用，当前无使用授权。" : "保留当前授权和启用状态；固定企业资源仍需独立验权。"}
              impact={release ? `当前发布从 v${release.definition.packageVersion} 切换到 v${review.submission.packageVersion}。已有版本和工作台安装保留原内容。`
                : "创建首个发布版本，等待独立授权与启用。"}/></>
          : <>
            <Typography.Text>驳回 {review.submission.name} v{review.submission.packageVersion}。原发布版本保留，投稿作者可查看原因。</Typography.Text>
            <Form form={form} layout="vertical" disabled={pending} onFinish={values => submit(values.reason)}
              onValuesChange={(_, values) => setReason(values.reason ?? "")}>
              <Form.Item name="reason" label="驳回原因" rules={[{ required: true, whitespace: true, message: "请填写驳回原因。" }]}
                extra="最多 2,000 个字符。">
                <Input.TextArea rows={4} count={{ max: 2000, strategy: value => Array.from(value).length,
                  exceedFormatter: value => Array.from(value).slice(0, 2000).join("") }} placeholder="例如：请补充新增依赖的使用说明。"/>
              </Form.Item>
            </Form>
          </>}
        {pending && decision === "reject" && <div role="status"><Space><Spin size="small"/>正在保存审核结果…</Space></div>}
        {mutation.error && <Alert type={conflict ? "warning" : "error"} showIcon
          title={conflict ? "审核内容已变化" : approvalUnconfirmed ? "发布结果尚未确认" : "审核操作未完成"}
          description={conflict ? "重新审阅投稿和当前发布后再确认。" : approvalUnconfirmed
            ? `${mutation.error.message}。可重试同次操作以读取结果。` : mutation.error.message}/>}
      </Space>
    </Modal>}
  </>;
}
