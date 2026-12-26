import { useT, type MessageKey } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Input, Select, Space, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { OrganizationGrantDrawer, OrganizationScope } from "@mothership/publications/web";
import { FailureText, ThemeEmblem, KeyOutlined, PageHeader, PlusOutlined, ResourceActions, ResourceBrowser, useResourceSnapshot, ResourceInspector, ResourceRowContent, ResourceSection, SearchOutlined, StatusBadge, usePermissions } from "@mothership/ui";
import { SkillActionDialog } from "./actions";
import { SkillDrawer, type SkillTab } from "./detail";
import { byteSize } from "./files";
import { currentSkillVersion, readSkillImpact, skillBrowserStatuses, skillFileBytes, skillPath, skillRowStatuses, skillVersionFiles,
  type SkillAction, type SkillApi, type SkillEntry } from "./resource";
import { SkillUploadDrawer } from "./upload";
import "./skills.css";

function ReleaseStatus({ entry }: { entry: SkillEntry }) {
  const t = useT();
  return <Space wrap size={4}>
    {skillRowStatuses(entry).map(({ key, tone }) => <StatusBadge key={key} tone={tone}>{t(key)}</StatusBadge>)}
  </Space>;
}

function SkillReadiness({ api, entry, grantAction }: {
  api: SkillApi; entry: SkillEntry; grantAction: ReactNode;
}) {
  const t = useT();
  const version = currentSkillVersion(entry);
  const definition = version?.definition ?? entry.draft?.definition;
  const files = skillVersionFiles(entry, version);
  return <>
    <ResourceSection title={t("skills.inspectDetails")} extra={grantAction}>
      {definition?.description && <Typography.Paragraph className="skill-description">{definition.description}</Typography.Paragraph>}
      {definition && <Descriptions column={1} size="small" items={[
        { key: "package", label: version ? t("skills.package") : t("skills.draftPackage"), children: t("skills.fileSummary", { count: files.length, value2: byteSize(skillFileBytes(files)) }) },
      ]}/>}
      {!entry.enabled && <Typography.Paragraph type="secondary">{t("common.resourceStaysDisabledEnableAndGrant")}</Typography.Paragraph>}
      {version && entry.draft && <Typography.Paragraph type="secondary">{t("skills.draftAvailablePublishedContentIsUnchanged")}</Typography.Paragraph>}
      {definition && <details key={version?.id ?? entry.id}>
        <summary>{t("skills.filePreview")}</summary>
        {files.length ? <ul className="skill-reference-list skill-break">{files.map(file => <li key={file.path}>
          <Typography.Text code>{file.path}</Typography.Text><Typography.Text type="secondary">{byteSize(file.size)}</Typography.Text>
        </li>)}</ul> : <Typography.Text type="secondary">{t("skills.noFiles")}</Typography.Text>}
      </details>}
    </ResourceSection>
    <ResourceSection title={<><ThemeEmblem kind="organization"/>{t("common.access")}</>}>
      <Descriptions column={1} size="small" items={[
        { key: "organizations", label: t("common.organization"), children: <OrganizationScope api={api} organizationIds={entry.organizationIds}/> },
        { key: "users", label: t("publications.selectedUsers"), children: entry.userIds?.length
          ? <OrganizationScope api={api} organizationIds={[]} userIds={entry.userIds} expanded/> : t("common.none") },
      ]}/>
    </ResourceSection>
  </>;
}

/** Lists platform Skills and opens their file viewer, upload and independent grant controls. */
export function SkillsPage({ api }: { api: SkillApi }) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<MessageKey | "all">("all");
  const [view, setView] = useState<{ id: string; tab: SkillTab; version?: string }>();
  const [upload, setUpload] = useState<true | SkillEntry>();
  const [grant, setGrant] = useState<SkillEntry>();
  const [pending, setPending] = useState<{ entry: SkillEntry; action: SkillAction }>();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const entries = useQuery({ queryKey: [skillPath], queryFn: () => api<SkillEntry[]>(skillPath) });
  const { data: resources } = useResourceSnapshot(entries, client, [skillPath]);
  const unavailable = entries.isError && !resources;
  const shown = resources?.find(({ id }) => id === view?.id);
  const filter = search.trim().toLocaleLowerCase();
  const filtered = !!filter || statusFilter !== "all";
  const visible = (resources ?? []).filter((entry) =>
    [entry.name, entry.key, entry.draft?.definition.description, currentSkillVersion(entry)?.definition.description]
      .some((value) => value?.toLocaleLowerCase().includes(filter)) &&
    (statusFilter === "all" || skillBrowserStatuses(entry).some(({ key }) => key === statusFilter)));
  const emptyText = unavailable ? t("common.couldNotLoadList") : filtered ? <Space orientation="vertical" size={8}>
    {t("skills.noMatchingSkills")}
    <Button onClick={() => { setSearch(""); setStatusFilter("all"); }}>{t("skills.clearFilters")}</Button>
  </Space> : t("skills.noSkillsYet");
  const reload = () => client.invalidateQueries({ queryKey: [skillPath] });
  const noteKey = pending ? `${pending.entry.id}:${pending.entry.draft?.revision ?? ""}` : "";
  const viewAction = (entry: SkillEntry) => <Button data-resource-handoff type="primary" onClick={() => setView({ id: entry.id, tab: "files" })}>{t("common.view")}</Button>;
  const grantAction = (entry: SkillEntry) => permissions["skill.grant"] && <Button data-resource-handoff size="small" icon={<KeyOutlined aria-hidden="true"/>}
    onClick={() => setGrant(entry)}>{t("skills.manageAccess")}</Button>;
  const otherActions = (entry: SkillEntry) => <>
    {permissions["skill.write"] && <Button data-resource-handoff type="link" onClick={() => setUpload(entry)}>{t("skills.uploadReplacement")}</Button>}
    {permissions["skill.enable"] && <Button data-resource-handoff type="link" danger={entry.enabled} onClick={() => setPending({ entry, action: { type: entry.enabled ? "disable" : "enable" } })}>{entry.enabled ? t("common.disable") : t("common.enable")}</Button>}
    {permissions["skill.write"] && <Button data-resource-handoff type="link" danger onClick={() => setPending({ entry, action: { type: "delete" } })}>{t("common.delete")}</Button>}
  </>;
  const toolbar = <div className="ms-toolbar">
    <Input prefix={<SearchOutlined aria-hidden="true"/>} aria-label={t("skills.searchSkills")} placeholder={t("common.searchByNameOrKey")} allowClear value={search}
      onChange={(event) => setSearch(event.target.value)} className="skill-search"/>
    <Select<MessageKey | "all"> aria-label={t("common.status")} value={statusFilter} onChange={setStatusFilter} options={[
      { value: "all", label: t("common.allStatuses") },
      ...(["common.enabled", "common.disabled", "common.pendingRelease", "common.currentVersionWithdrawn", "common.unpublishedDraftAvailable"] as const).map(value => ({ value, label: t(value) })),
    ]}/>
  </div>;

  return <section className="ms-page">
    <PageHeader resourceType="skill" title={t("common.skills")} description={t("skills.pageDescription")}
      extra={permissions["skill.write"] && <Button type="primary" onClick={() => setUpload(true)} icon={<PlusOutlined aria-hidden="true"/>}>{t("skills.uploadSkill")}</Button>}/>
    {entries.error && <Alert type="error" showIcon title={<FailureText failure={entries.error}/>} action={<Button onClick={() => void entries.refetch()}>{t("common.retry")}</Button>}/>}
    <ResourceBrowser<SkillEntry> items={visible} kind="skill" label={t("common.skills")} loading={entries.isPending} error={unavailable}
      toolbar={toolbar} emptyText={emptyText} columns={[t("skills.skillName"), t("common.access"), t("common.status")]}
      renderItem={entry => <ResourceRowContent identity={<>
        <Typography.Text strong>{entry.name}</Typography.Text>
        <small className="ms-cell-note skill-break">{entry.key}</small>
      </>} scope={<OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>}
        status={<ReleaseStatus entry={entry}/>}/>}
      renderInspector={entry => {
        const version = currentSkillVersion(entry);
        return <ResourceInspector kind="skill" title={entry.name} subtitle={entry.key}
          classification={<>{t("common.skills")}{version && ` · v${version.number}`}</>}
          status={<ReleaseStatus entry={entry}/>}>
          <SkillReadiness api={api} entry={entry} grantAction={grantAction(entry)}/>
          <ResourceSection title={t("common.actions")}>
            <ResourceActions primary={viewAction(entry)}>{otherActions(entry)}</ResourceActions>
          </ResourceSection>
        </ResourceInspector>;
      }}/>
    {shown && view && <SkillDrawer open={!upload && !grant} key={shown.id} api={api} entry={shown} tab={view.tab} selectedId={view.version}
      onNavigate={(tab, version) => setView({ id: shown.id, tab, version })} onClose={() => setView(undefined)}
      onUpload={() => setUpload(shown)} onGrant={() => setGrant(shown)} onAction={(action) => setPending({ entry: shown, action })}/>}
    {upload && <SkillUploadDrawer key={upload === true ? "batch" : upload.id} api={api} path={skillPath} target={upload === true ? undefined : upload}
      onClose={() => setUpload(undefined)} onUseBatch={() => setUpload(true)} onImported={reload} onOpen={(id, draft) => {
        setUpload(undefined);
        setView({ id, tab: "files", version: draft ? "draft" : undefined });
      }}/>}
    <OrganizationGrantDrawer resourceFailure={unavailable ? entries : undefined} api={api} path={skillPath} entry={grant} open={!!grant} onClose={() => setGrant(undefined)} onSaved={reload}
      checkImpact={(entry, organizationIds, userIds) => readSkillImpact(api, entry, { organizationIds, userIds })}/>
    {pending && <SkillActionDialog api={api} {...pending} notes={notes[noteKey] ?? ""}
      onNotes={(value) => setNotes((previous) => ({ ...previous, [noteKey]: value }))} onClose={() => setPending(undefined)} onSuccess={async (published) => {
        await reload();
        if (["publish", "delete", "discard", "copy"].includes(pending.action.type)) setNotes((previous) => {
          const next = { ...previous };
          delete next[noteKey];
          return next;
        });
        setView((previous) => {
          if (!previous || previous.id !== pending.entry.id) return previous;
          if (pending.action.type === "delete") return undefined;
          if (pending.action.type === "discard") return { ...previous, version: undefined };
          if (pending.action.type === "copy" || published) return { ...previous, tab: "files", version: published ?? "draft" };
          return previous;
        });
      }}/>}
  </section>;
}
