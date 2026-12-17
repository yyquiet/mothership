import { useT } from "@mothership/ui/i18n";
import { Alert, Button, Input, Space, Table, Tag, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationGrantDrawer, OrganizationScope } from "@mothership/publications/web";
import { FailureText, usePermissions, PageHeader } from "@mothership/ui";
import { SkillActionDialog } from "./actions";
import { SkillDrawer, type SkillTab } from "./detail";
import { byteSize } from "./files";
import { currentSkillVersion, readSkillImpact, skillFileBytes, skillPath, skillVersionFiles,
  type SkillAction, type SkillApi, type SkillEntry } from "./resource";
import { SkillUploadDrawer } from "./upload";
import "./skills.css";

function ReleaseStatus({ entry }: { entry: SkillEntry }) {
  const t = useT();
  const version = currentSkillVersion(entry);
  return <Space wrap size={4}>
    {version ? <Tag color={version.withdrawnAt ? "error" : "success"}>{version.withdrawnAt ? t("common.currentVersionWithdrawn") : t("common.published2")}</Tag> : <Tag color="warning">{t("common.pendingRelease")}</Tag>}
    {!entry.enabled && <Tag>{t("common.disabled")}</Tag>}
    {version && entry.draft && <Tag color="warning">{t("common.unpublishedDraftAvailable")}</Tag>}
  </Space>;
}

/** Lists platform Skills and opens their file viewer, upload and independent grant controls. */
export function SkillsPage({ api }: { api: SkillApi }) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [view, setView] = useState<{ id: string; tab: SkillTab; version?: string }>();
  const [upload, setUpload] = useState<true | SkillEntry>();
  const [grant, setGrant] = useState<SkillEntry>();
  const [pending, setPending] = useState<{ entry: SkillEntry; action: SkillAction }>();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const entries = useQuery({ queryKey: [skillPath], queryFn: () => api<SkillEntry[]>(skillPath) });
  const shown = entries.data?.find(({ id }) => id === view?.id);
  const filter = search.trim().toLocaleLowerCase();
  const visible = (entries.data ?? []).filter((entry) =>
    [entry.name, entry.key, entry.draft?.definition.description, currentSkillVersion(entry)?.definition.description]
      .some((value) => value?.toLocaleLowerCase().includes(filter)));
  const reload = () => client.invalidateQueries({ queryKey: [skillPath] });
  const noteKey = pending ? `${pending.entry.id}:${pending.entry.draft?.revision ?? ""}` : "";

  return <section className="ms-page">
    <PageHeader title="Skill" description={t("skills.uploadFoldersAndReviewPackagesAnd")}
      extra={permissions["skill.write"] && <Button type="primary" onClick={() => setUpload(true)}>{t("skills.uploadSkill")}</Button>}/>
    <div className="ms-toolbar">
      <Input aria-label={t("skills.searchSkills")} placeholder={t("common.searchByNameOrKey")} allowClear value={search}
        onChange={(event) => setSearch(event.target.value)} className="skill-search"/>
      <Typography.Text type="secondary">{t("skills.newResourcesStartWithNoGrants2")}</Typography.Text>
    </div>
    {entries.error && <Alert type="error" showIcon title={<FailureText failure={entries.error}/>} action={<Button onClick={() => void entries.refetch()}>{t("common.retry")}</Button>}/>}
    <Table<SkillEntry> rowKey="id" dataSource={visible} loading={entries.isPending} scroll={{ x: 820 }}
      locale={{ emptyText: entries.isError ? t("common.couldNotLoadList") : filter ? t("skills.noMatchingSkills") : t("skills.noSkillsYet") }} pagination={{ hideOnSinglePage: true }} columns={[
        { title: t("common.nameAndKey"), render: (_, entry) => <>
          <Button type="link" className="skill-name-link" onClick={() => setView({ id: entry.id, tab: "files" })}>{entry.name}</Button>
          <small className="ms-cell-note skill-break">{entry.key}</small>
        </> },
        { title: t("common.currentVersion"), width: 100, render: (_, entry) => { const release = currentSkillVersion(entry); return release ? `v${release.number}` : "—"; } },
        { title: t("common.file"), width: 142, render: (_, entry) => {
          const files = skillVersionFiles(entry, currentSkillVersion(entry));
          return files.length ? t("skills.itemSummary", { count: files.length, value2: byteSize(skillFileBytes(files)) }) : "—";
        } },
        { title: t("common.access"), width: 134, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: t("common.publicationStatus"), width: 144, render: (_, entry) => <ReleaseStatus entry={entry}/> },
        { title: t("common.actions"), width: 181, fixed: "right", render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => setView({ id: entry.id, tab: "files" })}>{t("common.view")}</Button>
          {permissions["skill.write"] && <Button type="link" onClick={() => setUpload(entry)}>{t("skills.uploadReplacement")}</Button>}
          {permissions["skill.grant"] && <Button type="link" onClick={() => setGrant(entry)}>{t("common.access2")}</Button>}
          {permissions["skill.enable"] && <Button type="link" danger={entry.enabled} onClick={() => setPending({ entry, action: { type: entry.enabled ? "disable" : "enable" } })}>{entry.enabled ? t("common.disable") : t("common.enable")}</Button>}
          {permissions["skill.write"] && <Button type="link" danger onClick={() => setPending({ entry, action: { type: "delete" } })}>{t("common.delete")}</Button>}
        </Space> },
      ]}/>
    {shown && view && <SkillDrawer open={!upload && !grant} key={shown.id} api={api} entry={shown} tab={view.tab} selectedId={view.version}
      onNavigate={(tab, version) => setView({ id: shown.id, tab, version })} onClose={() => setView(undefined)}
      onUpload={() => setUpload(shown)} onGrant={() => setGrant(shown)} onAction={(action) => setPending({ entry: shown, action })}/>}
    {upload && <SkillUploadDrawer key={upload === true ? "batch" : upload.id} api={api} path={skillPath} target={upload === true ? undefined : upload}
      onClose={() => setUpload(undefined)} onUseBatch={() => setUpload(true)} onImported={reload} onOpen={(id, draft) => {
        setUpload(undefined);
        setView({ id, tab: "files", version: draft ? "draft" : undefined });
      }}/>}
    <OrganizationGrantDrawer api={api} path={skillPath} entry={grant} open={!!grant} onClose={() => setGrant(undefined)} onSaved={reload}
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
