import { useT, type MessageKey } from "@mothership/ui/i18n";
import type { ReactNode } from "react";
import { Alert, Button, Descriptions, Dropdown, Space, Table, Tabs, Tag, Typography } from "antd";
import { OrganizationScope, SystemResourceDrawer, type ResourcePageProps } from "@mothership/publications/web";
import { ThemeEmblem, ResourceSection, usePermissions, TableDateTime } from "@mothership/ui";
import type { OrganizationIds, SystemVersion } from "@mothership/publications/contracts";
import type { AgentDefinition, DependencyKind } from "../contracts";
import type { AgentEntry } from "./editor";
import type { AgentAction } from "./actions";
import { dependencyKinds, dependencyLabels, dependencyProblem, dependencySuccessor, dependencyUpdates, findUnavailableDependencies, findVersion, hasUnverifiedDependencies, toAgentDraft,
  preferredAgentVersion, type AgentDependencyCatalog } from "./dependencies";
import { DependencyMeta, InstructionPreview } from "./presentation";

type Api = ResourcePageProps["api"];
export type AgentVersion = SystemVersion<AgentDefinition>;
export type AgentTab = "overview" | "versions" | "access";

/** Reads the current publication pointer without falling back to an older version. */
export function currentAgentVersion(entry: AgentEntry) {
  return entry.versions.find(({ id }) => id === entry.currentVersionId);
}

function VersionStatus({ entry, version }: { entry: AgentEntry; version?: AgentVersion }) {
  const t = useT();
  if (!version) return <Tag color="warning">{t("common.draft")}</Tag>;
  if (version.withdrawnAt) return <Tag color="error">{t("common.withdrawn")}</Tag>;
  return version.id === entry.currentVersionId ? <Tag color="success">{t("common.currentRelease")}</Tag> : <Tag>{t("common.versionHistory")}</Tag>;
}

function AgentVersions({ entry, onView, onAction }: {
  entry: AgentEntry; onView: (id: string) => void; onAction: (action: AgentAction) => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const rows: { id: string; description: string; version?: AgentVersion }[] = [
    ...(entry.draft ? [{ id: "draft", description: entry.draft.definition.description }] : []),
    ...entry.versions.map((version) => ({ id: version.id, description: version.definition.description, version }))];
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <Alert type="info" title={t("agents.copyAPreviousVersionToCheck")}/>
    <Table rowKey="id" dataSource={rows} pagination={false} scroll={{ x: 700 }} size="small" columns={[
      { title: t("common.versionStatus"), width: 122, render: (_, row) => <Space orientation="vertical" size={4}>
        <Typography.Text strong>{row.version ? `v${row.version.number}` : t("common.pendingRelease")}</Typography.Text>
        <VersionStatus entry={entry} version={row.version}/>
      </Space> },
      { title: t("common.summary"), render: (_, row) => <Typography.Paragraph ellipsis={{ rows: 2 }} className="agent-version-description">
        {row.description}
      </Typography.Paragraph> },
      { title: t("common.releaseNotes"), width: 168, render: (_, row) => <div className="agent-version-notes">{row.version?.notes || "—"}</div> },
      { title: t("common.published"), width: 104, render: (_, row) => <TableDateTime value={row.version?.publishedAt}/> },
      { title: t("common.actions"), fixed: "right", width: 202, render: (_, { id, version }) => <Space size={8} wrap>
          <Button type="link" size="small" onClick={() => onView(id)}>{t("common.view")}</Button>
          {version ? <>
            {!version.withdrawnAt && permissions["agent.write"] && <Button type="link" size="small" onClick={() => onAction({ type: "copy", version })}>{t("common.copyToDraft")}</Button>}
            {permissions["agent.publish"] && <Button type="link" size="small" danger={!version.withdrawnAt}
              onClick={() => onAction({ type: version.withdrawnAt ? "restore" : "withdraw", version })}>
              {version.withdrawnAt ? t("common.restore") : t("common.withdraw")}
            </Button>}
          </> : <>
            {permissions["agent.publish"] && <Button type="link" size="small" onClick={() => onAction({ type: "publish" })}>{t("common.checkAndPublish")}</Button>}
            {permissions["agent.write"] && <Button type="link" size="small" danger onClick={() => onAction({ type: entry.versions.length ? "discard" : "delete" })}>
              {entry.versions.length ? t("common.discardDraft") : t("common.deleteUnpublishedResource")}
            </Button>}
          </>}
        </Space> },
    ]}/>
  </Space>;
}

function AgentOverview({ api, entry, catalog, definition, isDraft, refs, onAction, onView }: {
  api: Api; entry: AgentEntry; catalog: AgentDependencyCatalog; definition?: AgentDefinition; isDraft: boolean;
  refs: Pick<AgentDefinition, DependencyKind>; onAction: (action: AgentAction) => void; onView: (id: string) => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const latest = currentAgentVersion(entry);
  const issues = findUnavailableDependencies(refs, catalog, entry.organizationIds, entry.userIds);
  return <Space orientation="vertical" size={16} className="ms-full-width">
    {isDraft && <Alert type="warning" title={latest ? t("agents.previewingADraftTheLiveVersion", { number: latest.number }) : t("agents.previewingAnUnpublishedDraft")}
      action={<Space wrap>
        {permissions["agent.publish"] && <Button type="link" size="small" onClick={() => onAction({ type: "publish" })}>{t("common.checkAndPublish")}</Button>}
        {latest && <Button type="link" size="small" onClick={() => onView(latest.id)}>{t("common.viewCurrentRelease")}</Button>}
      </Space>}/>}
    {!isDraft && entry.draft && <Alert type="info" title={t("common.unpublishedDraftAvailable")}
      action={<Button type="link" size="small" onClick={() => onView("draft")}>{t("agents.previewDraft")}</Button>}/>}
    <Alert type="info" title={t("agents.usesTheCurrentDshModel")}
      description={t("agents.switchingAgentsKeepsYourSelectedModel")}/>
    <div className="agent-overview-grid">
      <section>
        <Typography.Title level={5}>{t("agents.instructionsReadOnly")}</Typography.Title>
        <InstructionPreview instructions={definition?.instructions}/>
      </section>
      <section>
        <Typography.Title level={5}>{isDraft ? t("agents.draftResources") : t("agents.publishedResources")}</Typography.Title>
        <div className="agent-choice-list">
          {dependencyKinds.every((kind) => !refs[kind]?.length) && <div className="agent-choice">
            {t("agents.instructionsOnlyNoSystemResourcesSelected")}
          </div>}
          {dependencyKinds.flatMap((kind) => (refs[kind] ?? []).map((id) => {
            const label = dependencyLabels[kind];
            const match = findVersion(catalog[kind] ?? [], id);
            if (!match) return <div className="agent-choice agent-choice-content" key={kind + id}>
              <span><Typography.Text strong>{label} {t("agents.pinnedVersion")}</Typography.Text>
                <Typography.Text type="secondary" className="agent-choice-meta">{id}</Typography.Text>
                {catalog[kind] && <Typography.Text type="danger" className="agent-choice-meta">{t("agents.dependencyDeletedOrVersionMissingEdit")}</Typography.Text>}</span>
              <Tag color="error">{catalog[kind] ? t("agents.versionMissing") : t("agents.catalogUnavailable")}</Tag>
            </div>;
            const { resource, version } = match;
            const problem = dependencyProblem(resource, version, entry.organizationIds, entry.userIds);
            const next = dependencySuccessor(resource, id);
            return <div className="agent-choice agent-choice-content" key={kind + id}>
              <span>
                <Typography.Text strong>{resource.name}</Typography.Text>
                <Typography.Text type="secondary" className="agent-choice-meta">{kind === "knowledge" ? t("agents.currentUpstreamContent", { label }) : t("agents.pinnedV", { label, number: version.number })}</Typography.Text>
                <DependencyMeta api={api} kind={kind} resource={resource} version={version} grants={entry.organizationIds}/>
              </span>
              <Space orientation="vertical" size={4} className="agent-choice-status">
                {problem && <Tag color="error">{problem}</Tag>}
                {next && <Tag color="warning">{t("agents.updateToV")}{next.number}</Tag>}
                {!problem && !next && <Tag color="success">{t("agents.available")}</Tag>}
              </Space>
            </div>;
          }))}
        </div>
      </section>
    </div>
    <section className="agent-authorization">
      <Typography.Title level={5}>{t("agents.access")} <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/></Typography.Title>
      <DependencyCoverage issues={issues} unverified={hasUnverifiedDependencies(refs, catalog)} organizationIds={entry.organizationIds} userIds={entry.userIds}/>
    </section>
  </Space>;
}

/** Resolves the draft's pinned version IDs without substituting newer catalog versions. */
export function draftDependencyRefs(entry: AgentEntry): Pick<AgentDefinition, DependencyKind> {
  const pins = entry.draft?.definition.pins;
  return {
    skills: Object.values(pins?.skills ?? {}),
    mcp: Object.values(pins?.mcp ?? {}),
    knowledge: Object.values(pins?.knowledge ?? {}),
    extensionResources: Object.values(pins?.extensionResources ?? {}),
  };
}

/** Independent lifecycle, publication and dependency observations for the list and its status filter. */
export function agentBrowserStatuses(entry: AgentEntry, catalog: AgentDependencyCatalog) {
  type Status = { key: MessageKey; tone: "success" | "warning" | "error" | "neutral" };
  const version = currentAgentVersion(entry);
  const refs = version?.definition ?? draftDependencyRefs(entry);
  const pins = version ? toAgentDraft(version.definition, catalog).pins : entry.draft?.definition.pins;
  const statuses: [Status, Status, ...Status[]] = [
    { key: !version ? "common.unpublished" : version.withdrawnAt ? "common.currentVersionWithdrawn" : "common.published2",
      tone: !version ? "neutral" : version.withdrawnAt ? "error" : "success" },
    { key: entry.enabled ? "common.enabled" : "common.disabled", tone: entry.enabled ? "neutral" : "warning" },
  ];
  if (entry.draft) statuses.push({ key: version ? "common.unpublishedDraftAvailable" : "common.draft", tone: "warning" });
  if (findUnavailableDependencies(refs, catalog, entry.organizationIds, entry.userIds).length) statuses.push({ key: "agents.dependencyUnavailable", tone: "error" });
  if (hasUnverifiedDependencies(refs, catalog)) statuses.push({ key: "agents.dependenciesUnverified", tone: "warning" });
  if (dependencyUpdates(pins, catalog).length) statuses.push({ key: "agents.updatesAvailable", tone: "warning" });
  return statuses;
}

export function agentRowStatuses(entry: AgentEntry, catalog: AgentDependencyCatalog) {
  const [publication, activation, ...additional] = agentBrowserStatuses(entry, catalog);
  if (!entry.enabled || publication.key !== "common.published2") return [publication, activation, ...additional];
  return [{ ...activation, tone: "success" as const }, ...additional];
}

/** Summarizes the exact current publication, or the draft when there is no current release. */
export function AgentReadiness({ api, entry, catalog, grantAction }: {
  api: Api; entry: AgentEntry; catalog: AgentDependencyCatalog; grantAction: ReactNode;
}) {
  const t = useT();
  const version = currentAgentVersion(entry);
  const refs = version?.definition ?? draftDependencyRefs(entry);
  const definition = version?.definition ?? entry.draft?.definition;
  const dependencies = dependencyKinds.flatMap((kind) => (refs[kind] ?? []).map((id) => {
    const match = findVersion(catalog[kind] ?? [], id);
    const label = dependencyLabels[kind];
    const problem = match && dependencyProblem(match.resource, match.version, entry.organizationIds, entry.userIds);
    return <li key={`${kind}:${id}`}>
      <Typography.Text strong>{match?.resource.name ?? id}</Typography.Text>
      <span className="ms-cell-note">{match
        ? kind === "knowledge" ? t("agents.currentUpstreamContent", { label }) : t("agents.pinnedV", { label, number: match.version.number })
        : <>{label} · {catalog[kind] ? t("agents.versionMissing") : t("agents.catalogUnavailable")}</>}
      </span>
      {problem && <Typography.Text type="danger">{problem}</Typography.Text>}
    </li>;
  }));
  return <>
    <ResourceSection title={t("agents.inspectDetails")} extra={grantAction}>
      {definition?.description && <Typography.Paragraph className="agent-version-description">{definition.description}</Typography.Paragraph>}
      {!entry.enabled && <Typography.Paragraph type="secondary">{t("common.resourceStaysDisabledEnableAndGrant")}</Typography.Paragraph>}
      {definition && <details key={version?.id ?? entry.id}>
        <summary>{t("agents.instructionsReadOnly")}</summary>
        <InstructionPreview instructions={definition.instructions}/>
      </details>}
    </ResourceSection>
    <ResourceSection title={version ? t("agents.publishedResources") : t("agents.draftResources")}>
      {dependencies.length ? <ul className="agent-change-list">{dependencies}</ul> :
        <Typography.Text type="secondary">{t("agents.instructionsOnlyNoSystemResourcesSelected")}</Typography.Text>}
      {hasUnverifiedDependencies(refs, catalog) &&
        <Typography.Text type="secondary">{t("agents.cannotVerifyAccessWhileTheDependency")}</Typography.Text>}
    </ResourceSection>
    <ResourceSection title={<><ThemeEmblem kind="organization"/>{t("common.access")}</>}>
      <Descriptions column={1} size="small" items={[
        { key: "organizations", label: t("common.organization"), children: <OrganizationScope api={api} organizationIds={entry.organizationIds}/> },
        { key: "users", label: t("publications.selectedUsers"), children: entry.userIds?.length
          ? <OrganizationScope api={api} organizationIds={[]} userIds={entry.userIds} expanded/> : t("common.none") },
      ]}/>
      {dependencies.length > 0 && <Typography.Text type="secondary">{t("agents.grantsDoNotIncludeDependencies")}</Typography.Text>}
    </ResourceSection>
  </>;
}

function DependencyCoverage({ issues, organizationIds, userIds, unverified }: { issues: string[]; organizationIds: OrganizationIds; userIds?: string[]; unverified: boolean }) {
  const t = useT();
  if (issues.length || unverified) return <Space orientation="vertical" size={8} className="ms-full-width">
    {issues.length > 0 && <Alert type="warning" showIcon title={t("agents.checkDependenciesAndAccess")} description={<ul className="agent-change-list">
      {[...new Set(issues)].map((issue) => <li key={issue}>{issue}</li>)}
    </ul>}/>}
    {unverified && <Alert type="warning" showIcon title={t("agents.cannotVerifyAccessWhileTheDependency")}/>}
  </Space>;
  return <Typography.Text type="secondary">{organizationIds?.length === 0 && !userIds?.length
    ? t("agents.noAccessGrantedYetPublishNow")
    : t("agents.allPinnedDependenciesAreCheckedAgainst")}</Typography.Text>;
}

/** Displays the selected Agent version and provides draft, history, and access controls. */
export function AgentDetails({ api, entry, catalog, selectedId, tab, onView, onTab, onClose, onEdit, onGrant, onAction,
  editEnabled, hasUpdates, open = true }: {
  api: Api; entry: AgentEntry; catalog: AgentDependencyCatalog; selectedId?: string; tab: AgentTab;
  onView: (id: string) => void; onTab: (tab: AgentTab) => void; onClose: () => void;
  onEdit: (refresh?: boolean) => void; onGrant: () => void; onAction: (action: AgentAction) => void;
  editEnabled: boolean; hasUpdates: boolean; open?: boolean;
}) {
  const t = useT();
  const permissions = usePermissions();
  const explicit = selectedId === "draft" && entry.draft || entry.versions.some(({ id }) => id === selectedId) ? selectedId : undefined;
  const selection = preferredAgentVersion(entry, explicit);
  const isDraft = selection === "draft";
  const version = entry.versions.find(({ id }) => id === selection);
  const candidate = isDraft ? entry.draft : version;
  const refs = isDraft ? draftDependencyRefs(entry) : version?.definition ?? {};
  const active = entry.versions.filter(({ withdrawnAt }) => !withdrawnAt);
  const publishedIssues = active.flatMap(({ definition }) => findUnavailableDependencies(definition, catalog, entry.organizationIds, entry.userIds));
  const more = [
    ...(permissions["agent.enable"] ? [{ key: "enabled", label: entry.enabled ? t("common.disableResource") : t("common.enableResource"), danger: entry.enabled }] : []),
    { key: "history", label: t("common.activityLog") },
    ...(permissions["agent.write"] ? [{ key: "delete", label: t("agents.deleteAgent"), danger: true }] : []),
  ];
  return <SystemResourceDrawer open={open} title={candidate?.name ?? entry.name}
    status={<Space size={4} wrap>
      {version && <Tag>v{version.number}</Tag>}
      <VersionStatus entry={entry} version={version}/>
      <Tag color={entry.enabled ? "default" : "warning"}>{entry.enabled ? t("common.enabled") : t("common.disabled")}</Tag>
    </Space>}
    subtitle={<>{candidate?.definition.description} <Typography.Text type="secondary" code>{entry.key}</Typography.Text></>}
    actions={<>
      {permissions["agent.write"] && <Button onClick={() => onEdit()} disabled={!editEnabled}>{t("agents.editDraft")}</Button>}
      {permissions["agent.write"] && <Button onClick={() => onEdit(true)} disabled={!editEnabled || !hasUpdates}>{t("agents.updateDependencies")}</Button>}
      <Dropdown trigger={["click"]} menu={{ items: more, onClick: ({ key }) => {
        if (key === "enabled") onAction({ type: "enabled", enabled: !entry.enabled });
        if (key === "history") onAction({ type: "history" });
        if (key === "delete") onAction({ type: "delete" });
      } }}><Button>{t("agents.more")}</Button></Dropdown>
    </>} onClose={onClose}>
    <Tabs activeKey={tab} onChange={(key) => onTab(key as AgentTab)} items={[
      { key: "overview", label: t("common.overview"), children: <AgentOverview api={api} entry={entry} catalog={catalog} definition={candidate?.definition}
        isDraft={isDraft} refs={refs} onAction={onAction} onView={onView}/> },
      { key: "versions", label: t("common.versionsAndDrafts"), children: <AgentVersions entry={entry} onAction={onAction} onView={onView}/> },
      { key: "access", label: t("common.accessAndReferences"), children: <Descriptions size="small" column={1} items={[
        { key: "scope", label: t("common.access"), children: <Space wrap>
          <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>
          {permissions["agent.grant"] && <Button type="link" size="small" onClick={onGrant}>{t("common.editAccess")}</Button>}
        </Space> },
        { key: "rule", label: t("agents.accessRules"), children: t("common.newResourcesStartWithNoGrants") },
        { key: "enabled", label: t("common.resourceStatus"), children: <Tag color={entry.enabled ? "success" : "warning"}>
          {entry.enabled ? t("common.enabled") : t("common.disabled")}
        </Tag> },
        { key: "dependencies", label: t("agents.dependencyCoverage"), children: active.length > 0 ? <DependencyCoverage issues={publishedIssues}
          unverified={active.some(({ definition }) => hasUnverifiedDependencies(definition, catalog))}
          organizationIds={entry.organizationIds} userIds={entry.userIds}/> : t("agents.checkCoverageAfterPublication") },
      ]}/> },
    ]}/>
  </SystemResourceDrawer>;
}
