import { currentLanguage, failureMessage, useT } from "@mothership/ui/i18n";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Space, Spin, Tabs, Tag, Typography } from "antd";
import { ThemePreview, ThemeUsage } from "./themes";
import { Audit } from "./audit";
import { Features, FeatureChanges, type Repairs } from "./features";
import { FailureText, WorkDrawer, type BrowserApi } from "@mothership/ui";
import { Settings } from "./settings";
import { declaresModels, extensionText, runtimeCleanupErrors, slotDefinitions, type Candidate, type Installation, type ThemeImpact } from "../contracts";
import { destinations, manifestOf, navigationChanges, path, slotTitle } from "./management";

/** A reviewed upload includes the same revisions that the server inspected. */
export type Change = { current?: Installation; candidate?: Candidate; file?: File; undo?: boolean; themeImpact?: ThemeImpact };

/** Only a theme's details or disable confirmation needs a fresh usage snapshot. */
export function useThemeImpact(api: BrowserApi, item?: Installation) {
  const t = useT();
  const id = item && !item.uninstalled && manifestOf(item)?.theme ? item.id : undefined;
  const query = useQuery({
    queryKey: [path, "theme-impact", id, item?.revision],
    enabled: !!id, retry: false, gcTime: 0,
    queryFn: ({ signal }) => api<ThemeImpact | null>(`${path}/${id}/theme-impact`, "GET", undefined, signal),
  });
  if (!id) return {};
  // Never offer the previous count while a new review is loading or after a failed refresh.
  if (query.isPending || query.isFetching || !query.isFetchedAfterMount) return { feedback: <Spin/> };
  if (query.error || !query.data) return { feedback:
    <Alert type={query.error ? "error" : "warning"} showIcon
      title={query.error ? <FailureText failure={query.error}/> : t("extensions.themeImpactUnavailable")}
      action={<Button onClick={() => void query.refetch()}>{t("common.retry")}</Button>}/> };
  return { impact: query.data };
}

function ThemeDetails({ api, item }: { api: BrowserApi; item: Installation }) {
  const { feedback, impact } = useThemeImpact(api, item);
  return feedback ?? (impact && <ThemeUsage impact={impact}/>);
}

/** 上一次启动的诊断不会因保存新选择消失；同时说明当前选择，避免重复操作。 */
export function ActivationDiagnostic({ item, detailed = false }: { item: Installation; detailed?: boolean }) {
  const t = useT();
  if (!item.failure) return null;
  const { code, params } = item.failure;
  const failure = { code, details: { params } };
  return <>
    {item.pendingProvider && t("extensions.lastBindingAttempt")}
    {detailed ? <FailureText failure={failure} /> : failureMessage(failure)}
    {item.pendingProvider ? <><br />{t("extensions.applyProvider", { provider: item.pendingProvider })}</>
      : params?.reason === "AMBIGUOUS" && <><br />{t("extensions.chooseProvider")}</>}
  </>;
}

/** Counts never imply a zero impact when the caller cannot inspect dependencies. */
export function Impact({ item }: { item: Installation }) {
  const t = useT();
  const i = item.impact;
  return (
    <Space orientation="vertical" size={6} className="ms-full-width">
      {i && (
        <>
          <div>
            {t("extensions.resources")} {i.resources ?? t("common.unknown")}　{t("common.version")} {i.versions ?? t("common.unknown")}　{t("common.access2")} {i.grants ?? t("common.unknown")}　{t("extensions.agentReferences")}{" "}
            {i.references ?? t("common.unknown")}
          </div>
          {i.referenceLabels?.map((name, n) => (
            <Typography.Text type="secondary" key={n}>
              {name}
            </Typography.Text>
          ))}
          {(i.resources === null || i.references === null) && (
            <Alert type="warning" showIcon title={i.failure ? <FailureText failure={i.failure} /> : t("extensions.cannotVerifyFullImpactCheckAccess")} />
          )}
        </>
      )}
      {!!item.bindings && (
        <Alert
          type="warning"
          showIcon
          title={t("extensions.linkedKnowledgeBases", { bindings: item.bindings })}
          description={t("extensions.restrictionsPersistIfTheDirectorySource")}
        />
      )}
      {manifestOf(item)?.appearance && (
        <Typography.Text type="secondary">{t("extensions.ifNoOtherBrandIsActive")}</Typography.Text>
      )}
      {!item.bindings && !i && !manifestOf(item)?.appearance && !manifestOf(item)?.theme && (
        <Typography.Text type="secondary">{t("extensions.noLinkedEnterpriseResourcesOrDirectory")}</Typography.Text>
      )}
    </Space>
  );
}

/** Version history is informational after removal and never offers a deleted package for rollback. */
export function ExtensionDetails({
  api,
  item,
  onClose,
  models,
  openSchedules,
  repair,
  initialTab,
  refresh,
  choose,
  disabled,
}: {
  api: BrowserApi;
  item: Installation;
  models?: React.ReactNode;
  openSchedules?: (installation: string) => void;
  repair?: Repairs;
  initialTab: string;
  refresh(): void;
  onClose(): void;
  choose: (c: Change) => void;
  disabled: boolean;
}) {
  const t = useT();
  const manifest = manifestOf(item);
  const cleanup = item.runtimeCleanup;
  return (
    <WorkDrawer open title={t("extensions.extensionDetails") + item.key} size={680} onClose={onClose} footer={null}>
      <Tabs defaultActiveKey={initialTab} items={[
        { key: "basic", label: t("extensions.basicTab"), children:
      <Space orientation="vertical" size={16} className="ms-full-width">
        {item.uninstalled && (
          <Alert
            type="info"
            showIcon
            title={t("extensions.uninstalledDataRetained")}
            description={t("extensions.uploadATrustedPackageAndVerify")}
          />
        )}
        {item.failure && <Alert type="error" showIcon title={t("extensions.loadDiagnostics")}
          description={<ActivationDiagnostic item={item} detailed />} />}
        {cleanup && <Alert showIcon type={cleanup.failure ? "error" : "info"}
          title={cleanup.failure ? t("extensions.runtimeCleanupFailed") : t("extensions.runtimeCleaning")}
          description={cleanup.failure && <>
            <FailureText failure={{ code: runtimeCleanupErrors[cleanup.failure] }} />
            {cleanup.failedAt && <div>{t("extensions.cleanupLastFailure", {
              time: new Date(cleanup.failedAt).toLocaleString(currentLanguage()), retries: cleanup.retries,
            })}</div>}
            {cleanup.nextRetryAt ? t("extensions.cleanupNextRetry", {
              time: new Date(cleanup.nextRetryAt).toLocaleTimeString(currentLanguage()),
            }) : t("extensions.cleanupManual")}
          </>} />}
        <strong>{t("extensions.linkedResourcesAndImpact")}</strong>
        <Impact item={item} />
        {manifest?.theme && !item.uninstalled && <ThemeDetails api={api} item={item}/>}
        {declaresModels(manifest) && models}
        {manifest?.schedules && <div>
          <strong>{t("extensions.scheduledTasks")} {manifest.schedules.length}</strong>
          {openSchedules && <Button type="link" onClick={() => openSchedules(item.id)}>{t("extensions.openScheduler")}</Button>}
          {manifest.schedules.map(task => <div key={task.key}>{task.title} {t("extensions.default")} {task.cron}{t("common.beijingTime")}</div>)}
        </div>}
        <strong>{item.running ? t("extensions.activeEntries") : t("extensions.declaredEntriesUnloaded")}</strong>
        {[...destinations(manifest)].map(([key, location]) => (
          <span key={key}>{location}</span>
        ))}
        {!destinations(manifest).size && <Typography.Text type="secondary">{t("extensions.noStandalonePagesOrTabs")}</Typography.Text>}
      </Space> },
        { key: "features", label: t("extensions.featureTab"), children:
          <Features api={api} item={item} repair={repair} refresh={refresh} disabled={disabled} scheduling={!!openSchedules}/> },
        ...(item.canConfigure && item.generation && manifest && Object.values(manifest.config).some(f => f.scope === "platform") ? [{
          key: "config", label: t("extensions.configTab"), children:
            <Settings key={item.generation} api={api} target={{ id: item.id, generation: item.generation, locales: manifest.locales }} scopes={["platform"]} />,
        }] : []),
        { key: "history", label: t("common.versionHistory2"), children:
      <Space orientation="vertical" size={16} className="ms-full-width">
        {item.history.map((h) => (
          <Card size="small" key={h.digest}>
            <Space wrap>
              <strong>v{h.manifest.version}</strong>
              {h.digest === item.running && <Tag color="success">{t("common.currentVersion")}</Tag>}
              {h.digest === item.desired && h.digest !== item.running && <Tag>{t("extensions.targetVersion")}</Tag>}
              {!h.available && <Tag>{t("extensions.packageUnavailable")}</Tag>}
            </Space>
            <div>
              {t("extensions.author")}　{h.manifest.author ?? t("extensions.notProvided")}　·　{h.manifest.format === 2 ? t("extensions.hostContract") + " " + h.manifest.host : t("extensions.rebuildRequired")}
            </div>
            <Typography.Paragraph className="console-ext-break" copyable>
              SHA-256 {h.digest}
            </Typography.Paragraph>
            {!item.uninstalled && h.available && item.desired !== h.digest && (
              <Button disabled={disabled || !!cleanup} onClick={() => choose({ current: item, candidate: h })}>
                {t("extensions.selectV")}{h.manifest.version}
              </Button>
            )}
          </Card>
        ))}
      </Space> },
        { key: "audit", label: t("extensions.auditTab"), children: <Audit api={api} item={item}/> },
      ]}/>
    </WorkDrawer>
  );
}

/** 比较前分别用两个版本自己的词典，避免切换语言被误报为移动菜单。 */
function localized(source?: Candidate["manifest"]) {
  if (!source) return;
  const language = currentLanguage();
  function titles<T extends { key: string; title: string }>(kind: string, items: T[]) {
    return items.map(v => ({ ...v, title: extensionText(source?.locales, language, kind + "." + v.key, v.title) }));
  }
  return { ...source, pages: titles("pages", source.pages), slots: titles("slots", source.slots),
    groups: source.groups && titles("groups", source.groups), resources: titles("resources", source.resources),
    schedules: source.schedules && titles("schedules", source.schedules) };
}

/** Preview menu and access changes before the server stores or selects a package. */
export function Review({ current, candidate, themeImpact }: Change) {
  const t = useT();
  const previous = localized(current?.history.find(v => v.digest === current.running)?.manifest);
  const manifest = localized(candidate?.manifest);
  const changes = navigationChanges(previous, manifest);
  function details(m: Candidate["manifest"]) {
    if (m.format !== 2) return <Alert type="warning" title={t("extensions.rebuildRequired")} />;
    const audiences = { authenticated: t("common.signedInAccounts"), organization: t("extensions.membersOfThisOrganization"),
      organizationAdmin: t("extensions.extensionAdministratorsInThisOrganization"), platform: t("extensions.platform") };
    const entries = [
      ...m.pages.map(page => ({ ...page, name: (page.area === "work" ? t("common.workspace") : t("extensions.administration")) + " / " + page.title })),
      ...m.slots.map(slot => ({ ...slot, name: slotTitle(slot.at) + " / " + slot.title })),
      ...m.operations.map(op => ({ ...op, name: op.method + " " + op.key })),
    ];
    return (
      <div>
        <strong>
          {m.key} · {m.version}
        </strong>
        <div>{t("extensions.authorStatement")} {m.author ?? t("extensions.notProvided")}</div>
        <div>{extensionText(m.locales, currentLanguage(), "name", m.name)} · {t("extensions.hostContract")} {m.host}</div>
        {m.description && <p>{extensionText(m.locales, currentLanguage(), "description", m.description)}</p>}
        {m.changelog && <p>{extensionText(m.locales, currentLanguage(), "changelog", m.changelog)}</p>}
        {m.theme && <ThemePreview theme={m.theme}/>}
        <div>{t("extensions.entryFiles")}{t("common.colon")}{Object.values(m.entry).join(", ") || t("common.none")}</div>
        {Object.entries(m.capabilities?.storage ?? {}).map(([k, v]) => <div key={k}>{k} ({v.permissions.join(", ")}) · {v.purpose}</div>)}
        {Object.entries(m.capabilities?.models ?? {}).map(([k, v]) => <div key={k}>{v.name} ({k}) · {v.purpose}</div>)}
        {m.capabilities?.scheduler && <div>{m.capabilities.scheduler.purpose}</div>}
        {m === manifest && candidate?.contracts && (!!m.operations.length || m.services || m.features) &&
          <details className="console-ext-break"><summary>{t("extensions.interfaces")}</summary>
            <pre className="console-ext-schema">{JSON.stringify({ ...candidate.contracts, dependencies: m.services, features: m.features }, null, 2)}</pre>
          </details>}
        {m.schedules?.map(task => <div key={task.key} className="console-ext-break">
          {t("extensions.backgroundTasks")}{t("common.labeledValue", { label: task.title, value: task.key })}· {task.cron} {t("extensions.beijingTime")} {task.timeoutSeconds ?? 600} {t("extensions.sec")}
          {current?.uninstalled || task.enabled === false ? t("extensions.pausedByDefault") : t("extensions.enabledByDefault")}
        </div>)}
        {m.schedules && <div>{t("extensions.tasksCanRunWithoutSignedIn")}</div>}
        {entries.map(entry => {
          const access = entry.access ?? "platform";
          const permissions = new Set<string>();
          if (access === "platform") permissions.add("extension.read");
          if ("method" in entry && entry.method === "PUT") permissions.add("extension.configure");
          if ("at" in entry) for (const action of slotDefinitions[entry.at].permissions) permissions.add(action);
          for (const action of entry.requires) permissions.add(action);
          return <div key={`${"at" in entry ? entry.at : "method" in entry ? entry.method : "page"}:${entry.key}`} className="console-ext-break">
            {entry.name}{t("common.colon")}{[audiences[access], ...permissions].join(t("common.listSeparator"))}
          </div>;
        })}
          {declaresModels(m) && <Alert type="warning" showIcon title={t("extensions.requestsModelAccess")} description={t("extensions.grantAccessAndSetABudget")}/>}
        <div>
          {t("extensions.configurationFields")}{t("common.colon")}
          {Object.entries(m.config)
            .map(([k, v]) => extensionText(m.locales, currentLanguage(), "config." + k, v.title) + " (" + v.type + ", " + v.scope + ", " + v.apply + ")")
            .join(t("common.listSeparator")) || t("common.none")}
        </div>
        <div>
          {t("extensions.contributions")}{t("common.colon")}
          {[
            m.directory && t("common.enterpriseDirectories"),
            m.knowledgePolicy && t("extensions.groupPolicy"),
            m.appearance && t("extensions.instanceBranding"),
            m.theme && t("common.visualTheme"),
            ...(m.schedules ?? []).map(v => v.title),
            ...m.resources.map((v) => v.title),
            ...m.pages.map((v) => v.title),
            ...m.slots.map((v) => v.title),
          ]
            .filter(Boolean)
            .join(t("common.listSeparator")) || "API"}
        </div>
      </div>
    );
  }
  return (
    <Space orientation="vertical" className="ms-full-width">
      {current?.uninstalled && manifest && (
        <Alert type="warning" showIcon title={t("extensions.reinstallingReusesExistingFilesAndSettings")}
          description={t("extensions.differentAuthorsCanUseTheSame")} />
      )}
      {current && manifest && <FeatureChanges previous={previous} next={manifest}/>}
      {previous && (
        <Card size="small" title={t("extensions.activeNow")}>
          {details(previous)}
        </Card>
      )}
      {manifest && (
        <Card size="small" title={t("extensions.afterRestart")}>
          {details(manifest)}
          <Typography.Paragraph copyable>SHA-256 {candidate!.digest}</Typography.Paragraph>
        </Card>
      )}
      {!!changes.length && (
        <Card size="small" title={t("extensions.navigationChanges")}>
          {changes.map((v, i) => (
            <div key={i}>{v}</div>
          ))}
        </Card>
      )}
      {current && <Impact item={current} />}
      {themeImpact && <ThemeUsage impact={themeImpact}/>}
      {previous && manifest && previous.author !== manifest.author && (
        <Alert type="warning" title={t("extensions.authorChangedVerifyTheSourceAgain")} />
      )}
      {manifest?.theme ? <Alert type="info" showIcon title={t("extensions.staticTheme")}
        description={t("extensions.themeReview")}/> :
        !manifest && current && manifestOf(current)?.theme ?
          <Alert type="warning" showIcon title={t("extensions.themeDisable")}
            description={t(themeImpact?.isDefault ? "extensions.themeDefaultLoss" : "extensions.themeSelectionLoss")}/> :
      <Alert
        type="warning"
        showIcon
        title={manifest ? t("extensions.onlyInstallPackagesWithIndependentlyVerified") : t("extensions.allExtensionFeaturesWillStopAfter")}
        description={
          manifest
            ? t("extensions.serverCodeRunsWithControlPlane")
            : t("extensions.settingsAndVersionHistoryAreRetained")
        }
      />}
    </Space>
  );
}
