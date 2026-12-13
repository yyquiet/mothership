import { useRef, useState } from "react";
import { Alert, App, Button, Card, Empty, Modal, Space, Tag, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PageHeader, type BrowserApi } from "@mothership/ui";
import { EnterpriseDirectories } from "@mothership/identity/web";
import type { Candidate, Installation } from "../contracts";

export { ExtensionView, useCatalog, extensionPath, extensionTabs } from "./loader";
type Summary = { items: Installation[]; storage: boolean; safe: boolean; sdkVersion: string };
type Change = { current?: Installation; candidate?: Candidate; file?: File };
const path = "/api/console-extensions";
function version(item: Installation, digest: string | null) {
  return item.history.find((v) => v.digest === digest)?.manifest.version ?? "停用";
}

function Review({ current, candidate }: Change) {
  const previous = current?.history.find((v) => v.digest === current.running)?.manifest;
  const manifest = candidate?.manifest;
  function details(m: NonNullable<typeof manifest>) {
    const actions = new Set([...m.pages, ...m.operations, ...m.slots].flatMap((v) => v.requires));
    if (m.operations.length || m.pages.length || m.slots.length) actions.add("extension.read");
    if (m.operations.some((op) => op.method === "PUT")) actions.add("extension.configure");
    if (m.slots.length) actions.add("knowledge.read");
    return (
      <div>
        <strong>
          {m.key} · {m.version}
        </strong>
        　作者自述 {m.author ?? "未提供"}
        <div>权限要求　{[...actions].join("、") || "无"}</div>
        <div>
          配置字段　
          {Object.entries(m.config)
            .map(([k, v]) => k + " (" + v + ")")
            .join("、") || "无"}
        </div>
        <div>
          贡献　
          {[
            m.directory && "企业目录",
            m.knowledgePolicy && "组策略",
            m.appearance && "实例品牌",
            ...m.resources.map((v) => v.title),
            ...m.pages.map((v) => v.title),
            ...m.slots.map((v) => v.title),
          ]
            .filter(Boolean)
            .join("、") || "API"}
        </div>
      </div>
    );
  }
  return (
    <Space orientation="vertical" className="ms-full-width">
      {previous && (
        <Card size="small" title="当前生效">
          {details(previous)}
        </Card>
      )}
      {manifest && (
        <Card size="small" title="重启后生效">
          {details(manifest)}
          <Typography.Paragraph copyable>SHA-256 {candidate!.digest}</Typography.Paragraph>
        </Card>
      )}
      {!!current?.bindings && <Alert type="warning" title={`影响 ${current.bindings} 个知识库，来源失效后将拒绝受限访问。`} />}
      {previous && manifest && previous.author !== manifest.author && (
        <Alert type="warning" title="作者信息发生变化，请重新核实来源。" />
      )}
      <Alert
        type="warning"
        showIcon
        title={manifest ? "仅安装已独立核实来源和摘要的包" : "重启后停止提供此扩展的所有能力"}
        description={
          manifest
            ? "服务端代码拥有控制层进程权限。同源页面可访问当前登录账号的数据。摘要无法证明作者身份。"
            : "保留配置和历史版本，可重新选择。"
        }
      />
    </Space>
  );
}

/** Administrative intent is confirmed against an inspected digest and a specific installation revision. */
export function ConsoleExtensionsPage({ api }: { api: BrowserApi }) {
  const { message } = App.useApp();
  const input = useRef<HTMLInputElement>(null);
  const [change, setChange] = useState<Change>();
  const summary = useQuery({ queryKey: [path], queryFn: ({ signal }) => api<Summary>(path, "GET", undefined, signal), staleTime: 0 });
  const review = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set("file", file);
      const candidate = await api<Candidate>(path + "/packages", "POST", form);
      setChange({ file, candidate, current: summary.data?.items.find((i) => i.key === candidate.manifest.key) });
    },
  });
  const save = useMutation({
    mutationFn: async ({ current, candidate, file }: Change) => {
      const revision = current?.revision ?? 0;
      if (file && candidate) {
        const form = new FormData();
        form.set("file", file);
        form.set("digest", candidate.digest);
        form.set("revision", String(revision));
        await api(path + "/packages", "POST", form);
      } else if (current) await api(path + "/" + current.key + "/selection", "PUT", { digest: candidate?.digest ?? null, revision });
    },
    onSuccess: async () => {
      setChange(undefined);
      void message.success("已保存，请重启控制层使变更生效。");
      await summary.refetch();
    },
  });
  const data = summary.data;
  return (
    <Space orientation="vertical" size={16} className="ms-full-width">
      <PageHeader
        title="控制台扩展"
        description="安装可信的企业扩展。变更在控制层下次启动时生效。"
        extra={
          <Button type="primary" disabled={!data?.storage} loading={review.isPending} onClick={() => input.current?.click()}>
            上传扩展包
          </Button>
        }
      />
      <input
        hidden
        type="file"
        accept=".zip"
        ref={input}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) review.mutate(file);
          e.currentTarget.value = "";
        }}
      />
      {data && <Typography.Text type="secondary">宿主 SDK {data.sdkVersion} · 接受 4 MiB 以内的 SDK ZIP 包</Typography.Text>}
      {data?.safe && <Alert type="warning" title="安全模式下所有外部扩展均未加载" />}
      {data && !data.storage && <Alert type="warning" title="配置对象存储后可安装扩展" />}
      {(summary.error || review.error) && <Alert type="error" title={(summary.error ?? review.error)?.message} />}
      {data && !data.items.length && <Empty description="尚未安装控制台扩展" />}
      {data?.items.map((item) => (
        <Card key={item.id} size="small">
          <Space orientation="vertical" className="ms-full-width">
            <Space wrap>
              <strong>{item.key}</strong>
              <Tag>当前 {version(item, item.running)}</Tag>
              {item.desired !== item.running && (
                <Tag color="warning">
                  期望 {version(item, item.desired)} · {item.failure ? "未生效" : "待重启"}
                </Tag>
              )}
            </Space>
            {item.failure && <Alert type="error" title={item.failure} />}
            <Space wrap>
              {item.history
                .filter((v) => v.digest !== item.desired)
                .map((candidate) => (
                  <Button key={candidate.digest} onClick={() => setChange({ current: item, candidate })}>
                    选择 {candidate.manifest.version}
                  </Button>
                ))}
              {item.desired && (
                <Button danger onClick={() => setChange({ current: item })}>
                  停用
                </Button>
              )}
            </Space>
          </Space>
        </Card>
      ))}
      <EnterpriseDirectories api={api} />
      {change && (
        <Modal
          open
          title={change.candidate ? "确认扩展来源与变更" : "确认停用 " + change.current?.key}
          okText={change.candidate ? "信任此包并应用" : "确认停用"}
          confirmLoading={save.isPending}
          onCancel={() => {
            setChange(undefined);
            save.reset();
          }}
          onOk={() => save.mutate(change)}
        >
          <Review {...change} />
          {save.error && <Alert type="error" title={save.error.message} />}
        </Modal>
      )}
    </Space>
  );
}
