import { translate, useT } from "@mothership/ui/i18n";
import { FailureText, usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Dropdown, Empty, Select, Space, Spin, Table, Tabs, Tag, Typography } from "antd";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import type { ResourceReference } from "@mothership/publications/contracts";
import { referenceLabel, OrganizationScope, ResourceHistory, SystemResourceDrawer } from "@mothership/publications/web";
import { TableDateTime } from "@mothership/ui";
import { isSkillManifest, skillArtifactName } from "../contracts";
import { SkillDownload, SkillFilesView } from "./file-preview";
import { byteSize, skillArchiveUrl } from "./files";
import { currentSkillVersion, legacySkillName, skillFileBytes, skillPath, skillReferenceCounts, skillVersionFiles,
  type SkillAction, type SkillApi, type SkillEntry, type SkillVersion } from "./resource";

export type SkillTab = "files" | "versions" | "access";
type VersionRow = { id: "draft"; version?: undefined } | { id: string; version: SkillVersion };

function versionState(entry: SkillEntry, version?: SkillVersion) {
  return !version ? { label: translate("common.draft"), color: "warning" } : version.withdrawnAt ? { label: translate("common.withdrawn"), color: "error" } :
    version.id === entry.currentVersionId ? { label: translate("common.currentRelease"), color: "success" } : { label: translate("common.versionHistory"), color: "default" };
}

function SkillReferences({ api, references }: { api: SkillApi; references: UseQueryResult<ResourceReference[]> }) {
  const t = useT();
  return <section className="skill-references">
    <Typography.Title level={5}>{t("common.currentReferences")}{references.data ? ` · ${references.data.length}` : ""}</Typography.Title>
    <Typography.Paragraph type="secondary">{t("skills.includesAgentVersionsDraftsAndPlugins")}</Typography.Paragraph>
    {references.isPending ? <Spin size="small"/> : references.error ? <Alert type="error" showIcon title={<FailureText failure={references.error}/>}/> :
      references.data?.length ? <ul className="skill-reference-list">{references.data.map((reference) =>
        <li key={referenceLabel(reference).key}>
          <Typography.Text strong>{referenceLabel(reference).label}</Typography.Text>
          <Typography.Text type="secondary"><OrganizationScope api={api} organizationIds={reference.organizationIds} userIds={reference.userIds}/></Typography.Text>
        </li>)}</ul> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("skills.noReferences")}/>}
  </section>;
}

/** Shows the immutable file viewer and the Skill's lifecycle and access tabs in the shared details drawer. */
export function SkillDrawer({ api, entry, selectedId, tab, onNavigate, onClose, onUpload, onGrant, onAction, open = true }: {
  api: SkillApi; entry: SkillEntry; selectedId?: string; tab: SkillTab; onNavigate: (tab: SkillTab, version?: string) => void;
  open?: boolean; onClose: () => void; onUpload: () => void; onGrant: () => void; onAction: (action: SkillAction) => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const [history, setHistory] = useState(false);
  const references = useQuery({ queryKey: ["skill-references", entry.id], enabled: tab !== "files", retry: false,
    queryFn: () => api<ResourceReference[]>(`${skillPath}/${entry.id}/references`) });
  const referenceCounts = skillReferenceCounts(references.data ?? []);
  const published = currentSkillVersion(entry);
  const version = selectedId === "draft" && entry.draft ? undefined : entry.versions.find(({ id }) => id === selectedId) ?? published;
  const selected = version?.id ?? (entry.draft ? "draft" : undefined);
  const definition = version?.definition ?? entry.draft?.definition;
  const files = skillVersionFiles(entry, version);
  const versionTitle = version ? `v${version.number}` : t("common.draft");
  const state = versionState(entry, version);
  const name = definition && isSkillManifest(definition) ? definition.name : version ? legacySkillName(entry, version) : entry.key;
  const base = `${skillPath}/${entry.id}/${version ? "versions/" + version.id : "draft"}`;
  const draftRevision = version ? undefined : entry.draft?.revision;
  const artifactName = skillArtifactName(entry.key, entry.id);
  const rows: VersionRow[] = [
    ...(entry.draft ? [{ id: "draft" as const }] : []),
    ...entry.versions.map((item) => ({ id: item.id, version: item })),
  ];

  return <SystemResourceDrawer open={open && !history} title={entry.name} subtitle={<span className="skill-description">
    <code>{entry.key}</code>{artifactName !== entry.key && <> {t("skills.artifactName")} <code>{artifactName}</code></>}{definition?.description && <> · {definition.description}</>}
  </span>} status={<>
    {selected && <Tag color={state.color}>{version ? versionTitle + " · " : ""}{state.label}</Tag>}
    <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? t("skills.resourceEnabled") : t("skills.resourceDisabled")}</Tag>
    {published && entry.draft && <Tag color="warning">{t("common.unpublishedDraftAvailable")}</Tag>}
  </>} onClose={onClose} actions={<Space wrap size={8}>
    {definition && <SkillDownload api={api} key={base + ":" + draftRevision} url={skillArchiveUrl(base, draftRevision)} filename={name + ".zip"} draft={draftRevision !== undefined}>{t("skills.downloadVersion")}</SkillDownload>}
    {permissions["skill.write"] && <Button onClick={onUpload}>{t("skills.uploadReplacement")}</Button>}
    <Dropdown trigger={["click"]} menu={{ items: [
      ...(permissions["skill.enable"] ? [{ key: "enabled", label: entry.enabled ? t("skills.disableSkill") : t("skills.enableSkill"), danger: entry.enabled }] : []),
      ...(permissions["skill.write"] ? [{ key: "delete", label: t("skills.deleteSkill"), danger: true }] : []),
      { key: "history", label: t("common.activityLog") },
    ], onClick: ({ key }) => key === "history" ? setHistory(true) : onAction({ type: key === "delete" ? "delete" : entry.enabled ? "disable" : "enable" }) }}>
      <Button>{t("common.more")}</Button>
    </Dropdown>
  </Space>}>
    <Tabs activeKey={tab} onChange={(key) => onNavigate(key as SkillTab, selected)} items={[{
      key: "files", label: t("skills.filePreview"), children: definition ? <>
        {version && entry.draft && <Alert className="skill-draft-notice" showIcon type="warning" title={t("skills.draftAvailablePublishedContentIsUnchanged")}
          action={<Button size="small" onClick={() => onNavigate("files", "draft")}>{t("common.viewDraft")}</Button>}/>}
        <div className="skill-detail-toolbar">
          <label htmlFor="skill-version">{t("skills.viewVersion")}</label>
          <Select id="skill-version" aria-label={t("skills.viewSkillVersion")} value={selected} options={rows.map(({ id, version }) => ({
            value: id, label: version ? `v${version.number} · ${versionState(entry, version).label}` : t("common.pendingDraft"),
          }))} onChange={(value) => onNavigate("files", value)}/>
          <Typography.Text type="secondary">{t("skills.access")}<OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> {t("skills.administratorsCanStillView")}</Typography.Text>
        </div>
        <div className="ms-resource-summary skill-statistics">
          <div><strong>{files.length}</strong><Typography.Text type="secondary">{t("skills.filesIncludingSkillMd")}</Typography.Text></div>
          <div><strong>{byteSize(skillFileBytes(files))}</strong><Typography.Text type="secondary">{t("skills.originalSize")}</Typography.Text></div>
          <div><strong>{versionTitle}</strong><Typography.Text type="secondary">{t("skills.preview")}</Typography.Text></div>
        </div>
        <SkillFilesView api={api} key={`${base}:${draftRevision ?? ""}`} name={name} files={files} base={base} revision={draftRevision}/>
        <Typography.Paragraph type="secondary" className="skill-file-note">{t("skills.readOnlySwitchMarkdownViewsInspect")}</Typography.Paragraph>
      </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("skills.noPackageAvailable")}/>,
    }, {
      key: "versions", label: t("common.versionsAndDrafts"), children: <Space orientation="vertical" className="ms-full-width" size={16}>
        <Alert type="info" showIcon title={t("skills.draftsCurrentReleaseAndHistoryAre")}/>
        <Table<VersionRow> rowKey="id" size="small" scroll={{ x: 725 }} pagination={false} dataSource={rows} columns={[
          { title: t("common.versionStatus"), width: 118, render: (_, { version }) => {
            const state = versionState(entry, version);
            return <><Typography.Text strong>{version ? `v${version.number}` : t("common.pendingRelease")}</Typography.Text>
              <div><Tag color={state.color}>{state.label}</Tag></div></>;
          } },
          { title: t("common.summary"), width: 155, render: (_, { version }) => {
            const listed = skillVersionFiles(entry, version);
            return t("skills.fileSummary", { count: listed.length, value2: byteSize(skillFileBytes(listed)) });
          } },
          { title: t("common.releaseNotes"), render: (_, { version }) => <span className="skill-release-notes">{version?.notes ?? "—"}</span> },
          { title: t("common.referencesPublished"), width: 135, render: (_, { version }) => version ? <>
            <div>{references.data ? t("skills.references", { count: referenceCounts.get(version.id) ?? 0 }) : references.isError ? t("skills.couldNotLoadReferences") : t("common.loadingReferences")}</div>
            <Typography.Text type="secondary"><TableDateTime value={version.publishedAt}/></Typography.Text>
          </> : t("common.notYetPublished") },
          { title: t("common.actions"), width: 268, render: (_, item) => <Space size={4} wrap>
            <Button size="small" type="link" onClick={() => onNavigate("files", item.id)}>{t("common.viewFiles")}</Button>
            {item.version ? <>
              {permissions["skill.write"] && <Button size="small" type="link" disabled={!!item.version.withdrawnAt} onClick={() => onAction({ type: "copy", version: item.version! })}>{t("common.copyToDraft")}</Button>}
              {permissions["skill.publish"] && <Button size="small" type="link" danger={!item.version.withdrawnAt} onClick={() => onAction({ type: item.version!.withdrawnAt ? "restore" : "withdraw", version: item.version! })}>
                {item.version.withdrawnAt ? t("common.restoreVersion") : t("common.withdrawVersion")}</Button>}
            </> : <>
              {permissions["skill.publish"] && <Button size="small" type="link" onClick={() => onAction({ type: "publish" })}>{t("common.checkAndPublish")}</Button>}
              {permissions["skill.write"] && <Button size="small" type="link" danger onClick={() => onAction({ type: entry.versions.length ? "discard" : "delete" })}>
                {entry.versions.length ? t("common.discardDraft") : t("common.deleteUnpublishedResource")}</Button>}
            </>}
          </Space> },
        ]}/>
        <SkillReferences api={api} references={references}/>
      </Space>,
    }, {
      key: "access", label: t("common.accessAndReferences"), children: <Space orientation="vertical" className="ms-full-width" size={16}>
        <Descriptions bordered size="small" column={1} items={[
          { key: "scope", label: t("common.access"), children: <Space wrap><OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>{permissions["skill.grant"] && <Button type="link" size="small" onClick={onGrant}>{t("common.editAccess")}</Button>}</Space> },
          { key: "default", label: t("common.defaultRules"), children: t("skills.newResourcesStartWithNoGrants") },
          { key: "status", label: t("common.resourceStatus"), children: <><Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? t("common.enabled") : t("common.disabled")}</Tag>{t("skills.manageActivationGrantsAndReleasesSeparately")}</> },
          { key: "impact", label: t("common.revocationImpact"), children: t("common.administratorsReviewAffectedOrganizationsUsersAnd") },
        ]}/>
        <SkillReferences api={api} references={references}/>
      </Space>,
    }]}/>
    {history && <WorkDrawer open title={t("common.activity", { name: entry.name })} footer={null} size={660} onClose={() => setHistory(false)}>
      <ResourceHistory api={api} path={skillPath} resourceId={entry.id}/>
    </WorkDrawer>}
  </SystemResourceDrawer>;
}
