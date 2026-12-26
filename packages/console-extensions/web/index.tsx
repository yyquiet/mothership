import { MessageError, translatedText, useT } from "@mothership/ui/i18n";
import { useRef, useState } from "react";
import { Alert, App, Badge, Button, Empty, Input, Modal, Select, Space, Spin, Switch, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ApiOutlined,
  ApartmentOutlined,
  FailureText,
  LineChartOutlined,
  PageHeader,
  PlusOutlined,
  SearchOutlined,
  usePermissions,
  type BrowserApi,
} from "@mothership/ui";
import type { Candidate, Installation, Summary } from "../contracts";
import { BuiltinRow, builtinName } from "./builtins";
import { ActivationDiagnostic, ExtensionDetails, Impact, Review, useThemeImpact, type Change } from "./details";
import { intent, manifestOf, needsRestart, path, retainedTheme, slotTitle, version } from "./management";
import { useRestart } from "./restart";
import { refreshTheme, ThemeSettings } from "./themes";
export { useMemberTheme, useLoginTheme } from "./themes";
import { ServiceSettings } from "./service-settings";
import { FeatureCounts, type Repairs } from "./features";
import "./style.css";
export { ExtensionView, useCatalog, extensionPath, extensionSlots } from "./loader";

function Contributions({ item }: { item: Installation }) {
  const t = useT();
  const m = manifestOf(item);
  if (!m) return null;
  const names = [
    m.directory && t("common.enterpriseDirectories"),
    m.schedules && t("extensions.scheduledTasks2", { value: m.schedules.length }),
    m.knowledgePolicy && t("extensions.knowledgeBasePermissions"),
    m.appearance && t("extensions.consoleAndDshAppearance"),
    m.theme && t("common.visualTheme"),
    ...m.resources.map((r) => r.title),
    ...m.pages.filter((p) => !m.resources.some((r) => r.pageKey === p.key)).map((p) => p.title),
    ...m.slots.map((s) => slotTitle(s.at) + " · " + s.title),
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

type Cleanup = { id: string; revision: number; cleanupPending: boolean; message?: string; code?: string };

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
  saved: (result: Cleanup, requestId: string) => void;
}) {
  const t = useT();
  const remove = useMutation({
    mutationFn: () => api.receipt<Cleanup>(path + "/" + item.id + "/uninstall", "POST", { revision: item.revision }),
    onSuccess: ({ data, requestId }) => saved(data, requestId),
  });
  return (
    <Modal
      open
      title={(item.cleanupPending ? t("extensions.retryCleanupOf") : t("extensions.uninstall")) + item.key + "？"}
      okText={item.cleanupPending ? t("extensions.retryCleanup") : t("extensions.uninstallAndKeepData")}
      okButtonProps={{ danger: true }}
      confirmLoading={remove.isPending}
      onCancel={() => {
        if (!remove.isPending) close();
      }}
      onOk={() => remove.mutate()}
    >
      <Space orientation="vertical">
        <p>{t("extensions.allInstallationPackagesWillBeRemoved")}</p>
        <Impact item={item} />
        {remove.error && <Alert type="error" showIcon title={<FailureText failure={remove.error} />} />}
      </Space>
    </Modal>
  );
}

function ChangeConfirmDialog({
  api,
  change,
  pending,
  disabled,
  error,
  onCancel,
  onOk,
}: {
  api: BrowserApi;
  change: Change;
  pending: boolean;
  disabled: boolean;
  error: Error | null;
  onCancel: () => void;
  onOk: (reviewed: Change) => void;
}) {
  const t = useT();
  const { current, candidate } = change;
  const historical = !!(current && candidate?.manifest.theme && !change.file && !change.undo);
  const preview = useQuery({
    queryKey: [path, "theme-preview", current?.id, candidate?.digest],
    enabled: historical, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => api<NonNullable<Candidate["manifest"]["theme"]>>(
      `${path}/${current!.id}/themes/${candidate!.digest}`, "GET", undefined, signal),
  });
  const { impact, feedback } = useThemeImpact(api, candidate ? undefined : current);
  const stale = !candidate && impact && error && "code" in error && error.code === "EXTENSION_STATE_CHANGED";
  const blocked = !!feedback || stale || (historical && (!preview.data || preview.isError));
  const reviewed = historical && candidate && preview.data
    ? { ...candidate, manifest: { ...candidate.manifest, theme: preview.data } } : candidate;
  return (
    <Modal
      open
      title={change.undo ? t("extensions.undoPendingChanges") : change.candidate ? t("extensions.verifySourceAndChanges") : t("extensions.confirmDisabling") + change.current?.key}
      width={680}
      styles={{ body: { maxHeight: "min(68dvh, calc(100dvh - 180px))", overflowY: "auto" } }}
      okText={change.undo ? t("extensions.confirmUndo") : change.candidate ? t("extensions.trustAndApply") : impact?.isDefault
        ? t("extensions.confirmThemeFallback") : t("common.confirmDisable")}
      confirmLoading={pending}
      okButtonProps={{ disabled: disabled || blocked }}
      onCancel={onCancel}
      onOk={() => { if (!blocked && !disabled && !pending) onOk({ ...change, themeImpact: impact }); }}
    >
      {feedback ?? (change.undo ? <p>{t("extensions.undoKeepsTheCurrentRuntimeState")}</p> :
        historical && preview.isError ? <Alert type="error" showIcon title={<FailureText failure={preview.error}/>}
          action={<Button loading={preview.isFetching} onClick={() => void preview.refetch()}>{t("common.retry")}</Button>}/> :
          historical && !preview.data ? <Spin/> : <Review {...change} candidate={reviewed} themeImpact={impact} />)}
      {error && <Alert type="error" showIcon title={<FailureText failure={error} />} />}
    </Modal>
  );
}

/** Restore the selected installation status on refresh. */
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
export function ConsoleExtensionsPage({ api, userId, models, openSchedules, repair }: {
  repair?: Repairs;
  api: BrowserApi; userId: string; models?: (id: string) => React.ReactNode; openSchedules?: (installation: string) => void;
}) {
  const t = useT();
  const permissions = usePermissions(),
    { message } = App.useApp();
  const input = useRef<HTMLInputElement>(null);
  const [change, setChange] = useState<Change>();
  const [uninstall, remove] = useState<Installation>();
  const [cleanup, setCleanup] = useState<{ userId: string; result: Cleanup; requestId: string }>();
  const [detail, setDetail] = useState<{ id: string; tab: string }>();
  const view = (id?: string, tab = "basic") => setDetail(id ? { id, tab } : undefined);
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
    refetchInterval: query => {
      const items = query.state.data?.items;
      if (items?.some(item => item.worker === "recovering" || (item.runtimeCleanup && !item.runtimeCleanup.failure))) return 3000;
      return items?.some(item => item.worker || item.runtimeCleanup) ? 15_000 : false;
    },
    staleTime: 0,
    retry: false,
  });
  const data = summary.data;
  // The response can arrive before the new revision is visible in the list. Never attach a later GET's trace.
  const pendingCleanup = cleanup?.userId === userId && data?.items.some(item =>
    item.id === cleanup.result.id && (item.revision < cleanup.result.revision ||
      (item.revision === cleanup.result.revision && item.cleanupPending)));
  const restart = useRestart(api, userId, data);
  const retryWorker = useMutation({
    mutationFn: ({ id, generation }: Installation) => api(`${path}/${id}/worker-retries`, "POST", { generation }),
    onSettled: async () => { await summary.refetch(); },
  });
  const retryCleanup = useMutation({
    mutationFn: ({ id, revision }: Installation) => api.receipt<{ pending: boolean; code?: string }>(
      `${path}/${id}/cleanup-retries`, "POST", { revision }),
    onSuccess: ({ data, requestId }) => {
      if (data.pending && data.code) void message.warning(<FailureText failure={{ code: data.code, requestId }} />);
    },
    onSettled: async () => { await summary.refetch(); },
  });
  const review = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set("file", file);
      const candidate = await api<Candidate & { revision: number; configRevision: number }>(path + "/packages", "POST", form);
      if (installKey && candidate.manifest.key !== installKey) throw new MessageError("extensions.packageKeyMismatch");
      const current = data?.items.find((i) => i.key === candidate.manifest.key);
      if ((current?.revision ?? 0) !== candidate.revision || (current?.configRevision ?? 0) !== candidate.configRevision)
        throw new MessageError("extensions.installationChangedRefreshAndSelectThe");
      return { file, candidate, current };
    },
    onSuccess: (c) => {
      save.reset();
      setChange(c);
    },
  });
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: async ({ current, candidate, file, themeImpact }: Change) => {
      const revision = current?.revision ?? 0,
        configRevision = current?.configRevision ?? 0;
      if (file && candidate) {
        const form = new FormData();
        form.set("file", file);
        form.set("digest", candidate.digest);
        form.set("revision", String(revision));
        form.set("configRevision", String(configRevision));
        await api(path + "/packages", "POST", form);
      } else if (current)
        await api(path + "/" + current.key + "/selection", "PUT", {
          digest: candidate?.digest ?? null,
          themeRevision: themeImpact?.revision,
          themeSelections: themeImpact?.selections,
          revision,
          configRevision,
        });
    },
    onError: (error, { themeImpact }) => {
      if (themeImpact && "code" in error && error.code === "EXTENSION_STATE_CHANGED")
        void refreshTheme(client);
    },
    onSuccess: async (_, c) => {
      setChange(undefined);
      archive(false);
      chooseTab("enterprise");
      search("");
      void message.success(c.undo ? t("extensions.pendingChangesUndone") : t("extensions.savedRestartTheConsoleToApply"));
      await Promise.all([summary.refetch(), refreshTheme(client)]);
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
  const issue = summary.error ?? review.error ?? retryWorker.error ?? retryCleanup.error;
  const disabled = restart.pending || save.isPending || review.isPending || retryWorker.isPending || !!summary.error;
  const built = tab === "builtin";
  const q = query.trim().toLowerCase();
  const installed = data?.items.filter((i) => !i.uninstalled) ?? [];
  const pending = installed.filter((i) => needsRestart(i) && !i.failure);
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
  const selected = data?.items.find((i) => i.id === detail?.id);
  return (
    <section className="ms-page">
      <PageHeader
        title={t("common.manageExtensions")}
        description={t("extensions.manageEnterpriseExtensionsAndBuiltIn")}
        extra={
          <Space wrap>
            {restart.button}
            {permissions["extension.manage"] && <ThemeSettings api={api} disabled={disabled || !!data?.safe}/>}
            <ServiceSettings api={api} disabled={disabled} refresh={() => void summary.refetch()} />
            <Button
              type={pending.length ? "default" : "primary"}
              icon={<PlusOutlined />}
              disabled={!data?.storage || disabled}
              onClick={() => upload()}
            >
              {t("extensions.installExtension")}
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
      {pendingCleanup && cleanup && <Alert type="warning" showIcon closable onClose={() => setCleanup(undefined)}
        title={<FailureText failure={{
          code: cleanup.result.code,
          message: cleanup.result.message ?? t("extensions.unloadedPackageCleanupIncompleteRetryCleanup"),
          requestId: cleanup.requestId,
        }} />} />}
      {summary.isPending && <Spin />}
      {data?.safe && <Alert type="warning" showIcon title={t("extensions.enterpriseExtensionsAreUnloadedInSafe")} />}
      {data && !data.storage && <Alert type="warning" title={t("extensions.configureObjectStorageToInstallExtensions")} />}
      {issue && (
        <Alert
          type="error"
          showIcon
          title={<FailureText failure={issue} />}
          action={
            <Button
              onClick={() => {
                review.reset();
                if (!retryWorker.isPending) retryWorker.reset();
                if (!retryCleanup.isPending) retryCleanup.reset();
                void summary.refetch();
              }}
            >
              {t("common.refresh")}
            </Button>
          }
        />
      )}
      {data?.serviceChanges && <Alert type="warning" showIcon title={t("extensions.bindingsPending")} />}
      {pending.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t("extensions.pendingRestarts", { count: pending.length })}
          description={pending.map((i) => intent(i) + " · " + i.key).join(t("common.listSeparator"))}
        />
      )}
      {data && (
        <>
          <div className="console-ext-toolbar">
            <Tabs
              activeKey={tab}
              onChange={setTab}
              items={[
                { key: "enterprise", label: t("extensions.enterpriseExtensions") + installed.length },
                { key: "builtin", label: t("extensions.builtInExtensions") + data.builtins.length },
              ]}
            />
            <Space wrap>
              {!built && (
                <Select
                  aria-label={t("extensions.installationStatus")}
                  value={archived ? "removed" : "installed"}
                  options={[
                    { label: t("extensions.installed"), value: "installed" },
                    { label: t("extensions.uninstalled"), value: "removed" },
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
                placeholder={t("extensions.searchByNameOrKey")}
                allowClear
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </Space>
          </div>
          {built && <Alert type="info" showIcon title={t("extensions.builtInModulesUpdateWithThe")} />}
          {archived && (
            <Alert type="info" showIcon title={t("extensions.uninstalledExtensionsRetainConfigurationAndEnterprise")} />
          )}
          <div>
            {built
              ? modules.map((item) => <BuiltinRow key={item.key} item={item} />)
              : rows.map((i) => {
                  const m = manifestOf(i);
                  const waiting = needsRestart(i) && !i.failure;
                  const stopped = i.generation === null && !!i.running;
                  const active = i.history.find((h) => h.digest === i.running);
                  // Without a live version, "undo" would send digest:null and revoke policy and preferences.
                  const wouldRevokeTheme = !!m?.theme && (!active || stopped) && !!i.desired;
                  const reusable = i.history.filter((h) => h.available);
                  const failed = !!i.failure || !!i.runtimeCleanup?.failure;
                  const tripped = i.worker === "tripped";
                  return (
                    <article className="console-ext-row" key={i.id}>
                      <div className="console-ext-icon">
                        {m?.directory ? <ApartmentOutlined /> : m?.slots.length ? <LineChartOutlined /> : <ApiOutlined />}
                      </div>
                      <div className="console-ext-copy">
                        <strong>{i.key}</strong>　{active ? "v" + active.manifest.version : ""}
                        <small>
                          {m?.author ?? t("extensions.authorUnavailable")}
                          {i.desired !== i.running && t("extensions.target") + version(i, i.desired)}
                        </small>
                        <Contributions item={i} />
                        <FeatureCounts item={i} open={() => view(i.id, "features")} />
                        {i.failure && <div><Typography.Text type={i.pendingProvider ? "warning" : "danger"}>
                          <ActivationDiagnostic item={i} />
                        </Typography.Text></div>}
                      </div>
                      <div className="console-ext-ops">
                        <Badge
                          status={failed || tripped || i.cleanupPending ? "error" : i.runtimeCleanup || i.worker === "recovering" ? "processing" : waiting ? "warning" : i.running ? "success" : "default"}
                          text={tripped ? t("extensions.workerTripped") : i.worker === "recovering" ? t("extensions.workerRecovering") : intent(i)}
                        />
                        {tripped && i.desired && permissions["extension.restart"] && (
                          <Button disabled={disabled} loading={retryWorker.isPending && retryWorker.variables?.id === i.id}
                            onClick={() => retryWorker.mutate(i)}>{t("extensions.retryWorker")}</Button>
                        )}
                        {retainedTheme(i) && active?.available && (
                          <Button type="link" disabled={disabled} onClick={() => choose({ current: i, candidate: active })}>
                            {t("extensions.restoreRunningTheme")}
                          </Button>
                        )}
                        {i.runtimeCleanup ? (
                          i.runtimeCleanup.failure && permissions["extension.restart"] && (
                            <Button disabled={disabled} loading={retryCleanup.isPending && retryCleanup.variables?.id === i.id}
                              onClick={() => retryCleanup.mutate(i)}>{t("extensions.retryCleanup")}</Button>
                          )
                        ) : i.uninstalled ? (
                          i.cleanupPending ? (
                            permissions["extension.uninstall"] && (
                              <Button disabled={disabled} onClick={() => remove(i)}>
                                {t("extensions.retryCleanup")}
                              </Button>
                            )
                          ) : (
                            <Button disabled={disabled || !data.storage} onClick={() => upload(i.key)}>
                              {t("extensions.reinstall")}
                            </Button>
                          )
                        ) : waiting && !wouldRevokeTheme && !(stopped && !i.desired) ? (
                          <Button
                            type="link"
                            disabled={disabled}
                            onClick={() => choose({ current: i, candidate: stopped ? undefined : active, undo: true })}
                          >
                            {t("extensions.undo")}
                          </Button>
                        ) : failed || wouldRevokeTheme ? (
                          <Button type="link" disabled={disabled} onClick={() => choose({ current: i })}>
                            {t("common.disable")}
                          </Button>
                        ) : (
                          <Switch
                            aria-label={t("extensions.toggle") + i.key}
                            checked={!!i.running && !stopped}
                            disabled={disabled || (!i.running && !reusable.length)}
                            onChange={(on) => {
                              if (on && reusable.length > 1) view(i.id);
                              else choose({ current: i, candidate: on ? reusable[0] : undefined });
                            }}
                          />
                        )}
                        {!i.runtimeCleanup && !i.uninstalled && !i.running && !i.desired && !data.safe && permissions["extension.uninstall"] && (
                          <Button type="link" danger disabled={disabled} onClick={() => remove(i)}>
                            {t("extensions.uninstall2")}
                          </Button>
                        )}
                        <Button type="link" onClick={() => view(i.id)}>
                          {failed ? t("extensions.viewDiagnostics") : t("common.details")}
                        </Button>
                      </div>
                    </article>
                  );
                })}
            {!(built ? modules : rows).length && (
              <Empty description={q ? t("extensions.noMatchingExtensions") : archived ? t("extensions.noUninstallHistory") : t("extensions.noExtensionsInstalled")} />
            )}
          </div>
          <Typography.Text type="secondary">{t("extensions.hostContract")} {data.contractVersion}　{t("extensions.enterpriseExtensionZipFilesUpTo")}</Typography.Text>
        </>
      )}
      {selected && detail && <ExtensionDetails key={selected.id} api={api} item={selected} initialTab={detail.tab}
        refresh={() => void summary.refetch()} repair={repair} openSchedules={openSchedules} models={models?.(selected.id)}
        onClose={() => view()} choose={choose} disabled={disabled} />}
      {uninstall && (
        <Uninstall
          item={uninstall}
          api={api}
          close={() => remove(undefined)}
          saved={(result, requestId) => {
            remove(undefined);
            void summary.refetch();
            setCleanup(result.cleanupPending ? { userId, result, requestId } : undefined);
            if (!result.cleanupPending) {
              void message.success(translatedText(uninstall.cleanupPending ? "extensions.packageCleanupComplete" : "extensions.uninstallComplete"));
            }
          }}
        />
      )}
      {change && (
        <ChangeConfirmDialog
          api={api}
          change={change}
          pending={save.isPending}
          disabled={restart.pending || !!summary.error}
          error={save.error}
          onCancel={() => {
            if (!save.isPending) {
              setChange(undefined);
              if (save.error) void summary.refetch();
            }
          }}
          onOk={reviewed => save.mutate(reviewed)}
        />
      )}
    </section>
  );
}
