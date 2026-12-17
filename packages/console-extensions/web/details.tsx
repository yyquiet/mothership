import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Card, Space, Tag, Typography } from "antd";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { slotDefinitions, type Candidate, type Installation } from "../contracts";
import { destinations, manifestOf, navigationChanges, slotTitle } from "./management";

/** A reviewed upload includes the same revisions that the server inspected. */
export type Change = { current?: Installation; candidate?: Candidate; file?: File; undo?: boolean };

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
      {!item.bindings && !i && !manifestOf(item)?.appearance && (
        <Typography.Text type="secondary">{t("extensions.noLinkedEnterpriseResourcesOrDirectory")}</Typography.Text>
      )}
    </Space>
  );
}

/** Version history is informational after removal and never offers a deleted package for rollback. */
export function ExtensionDetails({
  item,
  onClose,
  models,
  openSchedules,
  choose,
  disabled,
}: {
  item: Installation;
  models?: React.ReactNode;
  openSchedules?: (installation: string) => void;
  onClose(): void;
  choose: (c: Change) => void;
  disabled: boolean;
}) {
  const t = useT();
  const manifest = manifestOf(item);
  return (
    <WorkDrawer open title={t("extensions.extensionDetails") + item.key} size={580} onClose={onClose} footer={null}>
      <Space orientation="vertical" size={16} className="ms-full-width">
        {item.uninstalled && (
          <Alert
            type="info"
            showIcon
            title={t("extensions.uninstalledDataRetained")}
            description={t("extensions.uploadATrustedPackageAndVerify")}
          />
        )}
        {item.failure && <Alert type="error" showIcon title={t("extensions.loadDiagnostics")} description={<FailureText failure={{ code: item.failureCode, message: item.failure }} />} />}
        <strong>{t("extensions.linkedResourcesAndImpact")}</strong>
        <Impact item={item} />
        {manifest?.requires.includes("models") && models}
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
        <strong>{t("common.versionHistory2")}</strong>
        {item.history.map((h) => (
          <Card size="small" key={h.digest}>
            <Space wrap>
              <strong>v{h.manifest.version}</strong>
              {h.digest === item.running && <Tag color="success">{t("common.currentVersion")}</Tag>}
              {h.digest === item.desired && h.digest !== item.running && <Tag>{t("extensions.targetVersion")}</Tag>}
              {!h.available && <Tag>{t("extensions.packageUnavailable")}</Tag>}
            </Space>
            <div>
              {t("extensions.author")}　{h.manifest.author ?? t("extensions.notProvided")}　·　SDK {h.manifest.sdk}
            </div>
            <Typography.Paragraph className="console-ext-break" copyable>
              SHA-256 {h.digest}
            </Typography.Paragraph>
            {!item.uninstalled && h.available && item.desired !== h.digest && (
              <Button disabled={disabled} onClick={() => choose({ current: item, candidate: h })}>
                {t("extensions.selectV")}{h.manifest.version}
              </Button>
            )}
          </Card>
        ))}
      </Space>
    </WorkDrawer>
  );
}

/** Preview menu and access changes before the server stores or selects a package. */
export function Review({ current, candidate }: Change) {
  const t = useT();
  const previous = current?.history.find((v) => v.digest === current.running)?.manifest;
  const manifest = candidate?.manifest;
  const changes = navigationChanges(previous, manifest);
  function details(m: NonNullable<typeof manifest>) {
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
        　{t("extensions.authorStatement")} {m.author ?? t("extensions.notProvided")}
        {m.requires.includes("storage") && <div>{t("extensions.fileStorageAccessIncludesBusinessFiles")}</div>}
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
            {entry.name}{t("common.colon")}{[audiences[access], ...permissions].join(translate("common.listSeparator"))}
          </div>;
        })}
          {m.requires.includes("models") && <Alert type="warning" showIcon title={t("extensions.requestsModelAccess")} description={t("extensions.grantAccessAndSetABudget")}/>}
        <div>
          {t("extensions.configurationFields")}　
          {Object.entries(m.config)
            .map(([k, v]) => k + " (" + v + ")")
            .join(translate("common.listSeparator")) || t("common.none")}
        </div>
        <div>
          {t("extensions.contributions")}　
          {[
            m.directory && t("common.enterpriseDirectories"),
            m.knowledgePolicy && t("extensions.groupPolicy"),
            m.appearance && t("extensions.instanceBranding"),
            ...(m.schedules ?? []).map(v => v.title),
            ...m.resources.map((v) => v.title),
            ...m.pages.map((v) => v.title),
            ...m.slots.map((v) => v.title),
          ]
            .filter(Boolean)
            .join(translate("common.listSeparator")) || "API"}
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
      {previous && manifest && previous.author !== manifest.author && (
        <Alert type="warning" title={t("extensions.authorChangedVerifyTheSourceAgain")} />
      )}
      <Alert
        type="warning"
        showIcon
        title={manifest ? t("extensions.onlyInstallPackagesWithIndependentlyVerified") : t("extensions.allExtensionFeaturesWillStopAfter")}
        description={
          manifest
            ? t("extensions.serverCodeRunsWithControlPlane")
            : t("extensions.settingsAndVersionHistoryAreRetained")
        }
      />
    </Space>
  );
}
