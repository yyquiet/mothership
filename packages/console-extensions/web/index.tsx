import { useRef, useState } from "react";
import { Alert, App, Badge, Button, Empty, Input, Modal, Select, Space, Spin, Switch, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ApiOutlined,
  ApartmentOutlined,
  LineChartOutlined,
  PageHeader,
  PlusOutlined,
  SearchOutlined,
  usePermissions,
  type BrowserApi,
} from "@mothership/ui";
import { slotDefinitions, type Candidate, type Installation, type SelectionResult, type Summary } from "../contracts";
import { BuiltinRow, builtinName } from "./builtins";
import { ExtensionDetails, Impact, Review, type Change } from "./details";
import { intent, manifestOf, path, publishCatalogChange, version } from "./management";
import { useRestart } from "./restart";
import "./style.css";
export { ExtensionView, useCatalog, extensionPath, extensionSlots } from "./loader";

function Contributions({ item }: { item: Installation }) {
  const m = manifestOf(item);
  if (!m) return null;
  const names = [
    m.directory && "企业目录",
    m.schedules && `定时任务 · ${m.schedules.length}`,
    m.knowledgePolicy && "知识库权限",
    m.appearance && "控制台与 DSH 外观",
    ...m.resources.map((r) => r.title),
    ...m.pages.filter((p) => !m.resources.some((r) => r.pageKey === p.key)).map((p) => p.title),
    ...m.slots.map((s) => slotDefinitions[s.at].title + " · " + s.title),
  ].filter(Boolean);
  return (
    <div className="console-ext-tags">
      {names.map((name, i) => (
        <Tag key={i} variant="filled">
          {name}
        </Tag>
      ))}
    </div>
  );
}

/** Only a verified disabled installation can be removed. Failed cleanup has its own retry action. */
function Uninstall({
  item,
  api,
  close,
  saved,
}: {
  item: Installation;
  api: BrowserApi;
  close: () => void;
  saved: (pending: boolean) => void;
}) {
  const remove = useMutation({
    mutationFn: () => api<{ cleanupPending: boolean }>(path + "/" + item.id + "/uninstall", "POST", { revision: item.revision }),
    onSuccess: (response) => saved(response.cleanupPending),
  });
  return (
    <Modal
      open
      title={(item.cleanupPending ? "重试清理 " : "卸载 ") + item.key + "？"}
      okText={item.cleanupPending ? "重试清理" : "卸载并保留数据"}
      okButtonProps={{ danger: true }}
      confirmLoading={remove.isPending}
      onCancel={() => {
        if (!remove.isPending) close();
      }}
      onOk={() => remove.mutate()}
    >
      <Space orientation="vertical">
        <p>将移除各版本安装包，不能再直接启用或回退。业务文件、配置、资源版本和审计记录会保留。模型授权将撤销，扩展预算将清零。</p>
        <Impact item={item} />
        {remove.error && <Alert type="error" showIcon title={remove.error.message} />}
      </Space>
    </Modal>
  );
}

/** Keep the uninstalled filter in the page URL so refreshing after uninstall does not hide retained records. */
function initialArchived() {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("status") === "removed";
}
function rememberArchived(value: boolean) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (value) url.searchParams.set("status", "removed");
  else url.searchParams.delete("status");
  window.history.replaceState(window.history.state, "", url.pathname + (url.search || "") + url.hash);
}

/** Review an immutable upload or a specific historical digest against the state the admin saw. */
export function ConsoleExtensionsPage({ api, userId, models, openSchedules }: {
  api: BrowserApi; userId: string; models?: (id: string) => React.ReactNode; openSchedules?: (installation: string) => void;
}) {
  const permissions = usePermissions(),
    { message } = App.useApp();
  const input = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const [change, setChange] = useState<Change>();
  const [uninstall, remove] = useState<Installation>();
  const [detail, view] = useState<string>();
  const [archived, setArchived] = useState(initialArchived);
  const archive = (value: boolean) => {
    setArchived(value);
    rememberArchived(value);
  };
  const [tab, chooseTab] = useState("enterprise");
  const [query, search] = useState("");
  const [installKey, target] = useState<string>();
  const summary = useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => api<Summary>(path, "GET", undefined, signal),
    staleTime: 0,
    refetchInterval: query => query.state.data?.items.some(i => i.runtimeCleanup === "正在清理旧实例") ? 2_000 : false,
    retry: false,
  });
  const data = summary.data;
  const restart = useRestart(api, userId, data);
  const review = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set("file", file);
      const candidate = await api<Candidate & { revision: number; configRevision: number }>(path + "/packages", "POST", form);
      if (installKey && candidate.manifest.key !== installKey) throw Error("安装包标识与当前扩展不一致");
      const current = data?.items.find((i) => i.key === candidate.manifest.key);
      if ((current?.revision ?? 0) !== candidate.revision || (current?.configRevision ?? 0) !== candidate.configRevision)
        throw Error("安装记录已变化，请刷新后重新选择安装包");
      return { file, candidate, current };
    },
    onSuccess: (c) => {
      save.reset();
      setChange(c);
    },
  });
  const save = useMutation({
    mutationFn: async ({ current, candidate, file }: Change) => {
      const revision = current?.revision ?? 0,
        configRevision = current?.configRevision ?? 0;
      if (file && candidate) {
        const form = new FormData();
        form.set("file", file);
        form.set("digest", candidate.digest);
        form.set("revision", String(revision));
        form.set("configRevision", String(configRevision));
        return api<SelectionResult>(path + "/packages", "POST", form);
      } else if (current)
        return api<SelectionResult>(path + "/" + current.key + "/selection", "PUT", {
          digest: candidate?.digest ?? null,
          revision,
          configRevision,
        });
      return undefined;
    },
    onSuccess: async (result, c) => {
      setChange(undefined);
      archive(false);
      chooseTab("enterprise");
      search("");
      if (result?.failure) void message.warning(`已保存，但新版本未生效：${result.failure}`);
      else if (result?.applied) void message.success("已保存并生效，无需重启控制台。");
      else void message.success(c.undo ? "已撤销待生效变更" : "已保存，请重启控制台使变更生效。");
      publishCatalogChange();
      await client.invalidateQueries({ queryKey: ["extension-catalog"] });
      await summary.refetch();
    },
  });
  function choose(c: Change) {
    view(undefined);
    save.reset();
    setChange(c);
  }
  function upload(key?: string) {
    review.reset();
    target(key);
    input.current?.click();
  }
  function setTab(key: string) {
    search("");
    chooseTab(key);
    archive(false);
  }
  const disabled = restart.pending || save.isPending || review.isPending || !!summary.error;
  const built = tab === "builtin";
  const q = query.trim().toLowerCase();
  const installed = data?.items.filter((i) => !i.uninstalled) ?? [];
  const pending = installed.filter((i) => i.desired !== i.running && !i.failure);
  const rows =
    data?.items.filter(
      (i) =>
        i.uninstalled === archived &&
        [
          i.key,
          manifestOf(i)?.author,
          ...(manifestOf(i)?.pages.map((p) => p.title) ?? []),
          ...(manifestOf(i)?.resources.map((r) => r.title) ?? []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(q),
    ) ?? [];
  const modules = data?.builtins.filter((i) => (i.key + builtinName(i.key)).toLowerCase().includes(q)) ?? [];
  const selected = data?.items.find((i) => i.id === detail);
  return (
    <section className="ms-page">
      <PageHeader
        title="扩展管理"
        description="管理企业扩展和内置功能。符合条件的扩展可即时启停和切换版本，其余变更在重启后生效。"
        extra={
          <Space wrap>
            {restart.button}
            <Button
              type={pending.length ? "default" : "primary"}
              icon={<PlusOutlined />}
              disabled={!data?.storage || disabled}
              onClick={() => upload()}
            >
              安装扩展
            </Button>
          </Space>
        }
      />
      <input
        hidden
        type="file"
        ref={input}
        accept=".zip"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) review.mutate(file);
          e.currentTarget.value = "";
        }}
      />
      {restart.panel}
      {summary.isPending && <Spin />}
      {data?.safe && <Alert type="warning" showIcon title="安全模式下未加载企业扩展，请修正版本后退出安全模式并重启。" />}
      {data && !data.storage && <Alert type="warning" title="配置对象存储后可安装扩展" />}
      {data && !data.schedulerEnabled && installed.some(i => manifestOf(i)?.schedules) && (
        <Alert type="warning" showIcon title="此部署未开启调度中心，扩展的定时任务不会运行。" />
      )}
      {(summary.error || review.error) && (
        <Alert
          type="error"
          showIcon
          title={(summary.error ?? review.error)?.message}
          action={
            <Button
              onClick={() => {
                review.reset();
                void summary.refetch();
              }}
            >
              刷新
            </Button>
          }
        />
      )}
      {pending.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={pending.length + " 项变更待重启"}
          description={pending.map((i) => intent(i) + " · " + i.key).join("，")}
        />
      )}
      {data && (
        <>
          <div className="console-ext-toolbar">
            <Tabs
              activeKey={tab}
              onChange={setTab}
              items={[
                { key: "enterprise", label: "企业扩展 " + installed.length },
                { key: "builtin", label: "内置扩展 " + data.builtins.length },
              ]}
            />
            <Space wrap>
              {!built && (
                <Select
                  aria-label="安装状态"
                  value={archived ? "removed" : "installed"}
                  options={[
                    { label: "已安装", value: "installed" },
                    { label: "已卸载", value: "removed" },
                  ]}
                  onChange={(v) => {
                    archive(v === "removed");
                    search("");
                  }}
                />
              )}
              <Input
                className="console-ext-search"
                prefix={<SearchOutlined />}
                placeholder="搜索名称或标识"
                allowClear
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </Space>
          </div>
          {built && <Alert type="info" showIcon title="内置模块随控制台更新。由部署配置控制的模块，请在部署环境中调整。" />}
          {archived && (
            <Alert type="info" showIcon title="已卸载扩展保留配置和企业数据。重新安装时需上传可信安装包并校验兼容性。" />
          )}
          <div>
            {built
              ? modules.map((item) => <BuiltinRow key={item.key} item={item} />)
              : rows.map((i) => {
                  const m = manifestOf(i);
                  const waiting = i.running !== i.desired && !i.failure;
                  const active = i.history.find((h) => h.digest === i.running);
                  const reusable = i.history.filter((h) => h.available);
                  const failed = !!i.failure;
                  return (
                    <article className="console-ext-row" key={i.id}>
                      <div className="console-ext-icon">
                        {m?.directory ? <ApartmentOutlined /> : m?.slots.length ? <LineChartOutlined /> : <ApiOutlined />}
                      </div>
                      <div className="console-ext-copy">
                        <strong>{i.key}</strong>　{active ? "v" + active.manifest.version : ""}
                        <small>
                          {m?.author ?? "未提供作者"}
                          {i.desired !== i.running && "　·　目标 " + version(i, i.desired)}
                        </small>
                        <Contributions item={i} />
                        {failed && <Typography.Text type="danger">{i.failure}</Typography.Text>}
                        {i.runtimeCleanup && <Typography.Text type="warning">{i.runtimeCleanup}</Typography.Text>}
                      </div>
                      <div className="console-ext-ops">
                        <Badge
                          status={failed || i.cleanupPending ? "error" : waiting ? "warning" : i.running ? "success" : "default"}
                          text={intent(i)}
                        />
                        {i.uninstalled ? (
                          i.cleanupPending ? (
                            permissions["extension.uninstall"] && (
                              <Button disabled={disabled} onClick={() => remove(i)}>
                                重试清理
                              </Button>
                            )
                          ) : (
                            <Button disabled={disabled || !data.storage} onClick={() => upload(i.key)}>
                              重新安装
                            </Button>
                          )
                        ) : waiting ? (
                          <Button
                            type="link"
                            disabled={disabled}
                            onClick={() => choose({ current: i, candidate: active, undo: true })}
                          >
                            撤销
                          </Button>
                        ) : failed ? (
                          <Button type="link" disabled={disabled} onClick={() => choose({ current: i })}>
                            停用
                          </Button>
                        ) : (
                          <Switch
                            aria-label={"启停 " + i.key}
                            checked={!!i.running}
                            disabled={disabled || (!i.running && (!reusable.length || !!i.runtimeCleanup))}
                            onChange={(on) => {
                              if (on && reusable.length > 1) view(i.id);
                              else choose({ current: i, candidate: on ? reusable[0] : undefined });
                            }}
                          />
                        )}
                        {!i.uninstalled && !i.running && !i.desired && !data.safe && permissions["extension.uninstall"] && (
                          <Button type="link" danger disabled={disabled || !!i.runtimeCleanup} onClick={() => remove(i)}>
                            卸载
                          </Button>
                        )}
                        <Button type="link" onClick={() => view(i.id)}>
                          {failed ? "查看诊断" : "详情"}
                        </Button>
                      </div>
                    </article>
                  );
                })}
            {!(built ? modules : rows).length && (
              <Empty description={q ? "没有匹配的扩展" : archived ? "暂无卸载记录" : "尚未安装扩展"} />
            )}
          </div>
          <Typography.Text type="secondary">宿主 SDK {data.sdkVersion}　·　企业扩展安装包为 ZIP，最大 64 MiB</Typography.Text>
        </>
      )}
      {selected && <ExtensionDetails item={selected} openSchedules={openSchedules} models={models?.(selected.id)} onClose={() => view(undefined)} choose={choose} disabled={disabled} />}
      {uninstall && (
        <Uninstall
          item={uninstall}
          api={api}
          close={() => remove(undefined)}
          saved={(incomplete) => {
            remove(undefined);
            archive(true);
            void summary.refetch();
            if (incomplete) void message.warning("已停用加载，安装包清理未完成，请重试清理。");
            else void message.success("已卸载，业务文件、配置和资源数据已保留。");
          }}
        />
      )}
      {change && (
        <Modal
          open
          title={change.undo ? "撤销待生效变更？" : change.candidate ? "确认扩展来源与变更" : "确认停用 " + change.current?.key}
          okText={change.undo ? "确认撤销" : change.candidate ? "信任此包并应用" : "确认停用"}
          confirmLoading={save.isPending}
          okButtonProps={{ disabled: restart.pending }}
          onCancel={() => {
            if (!save.isPending) setChange(undefined);
          }}
          onOk={() => save.mutate(change)}
        >
          {change.undo ? <p>撤销后保持当前运行状态，不移除已上传的安装包。</p> : <Review {...change} />}
          {save.error && <Alert type="error" showIcon title={save.error.message} />}
        </Modal>
      )}
    </section>
  );
}
