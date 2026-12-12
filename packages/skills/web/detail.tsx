import { usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Dropdown, Empty, Select, Space, Spin, Table, Tabs, Tag, Typography } from "antd";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { referenceLabel, type ResourceReference } from "@mothership/publications/contracts";
import { OrganizationScope, ResourceHistory, SystemResourceDrawer } from "@mothership/publications/web";
import { TableDateTime } from "@mothership/ui";
import { isSkillManifest, skillArtifactName } from "../contracts";
import { SkillDownload, SkillFilesView } from "./file-preview";
import { byteSize, skillArchiveUrl } from "./files";
import { currentSkillVersion, legacySkillName, skillFileBytes, skillPath, skillReferenceCounts, skillVersionFiles,
  type SkillAction, type SkillApi, type SkillEntry, type SkillVersion } from "./resource";

export type SkillTab = "files" | "versions" | "access";
type VersionRow = { id: "draft"; version?: undefined } | { id: string; version: SkillVersion };

function versionState(entry: SkillEntry, version?: SkillVersion) {
  return !version ? { label: "草稿", color: "warning" } : version.withdrawnAt ? { label: "已撤回", color: "error" } :
    version.id === entry.currentVersionId ? { label: "当前发布", color: "success" } : { label: "历史版本", color: "default" };
}

function SkillReferences({ api, references }: { api: SkillApi; references: UseQueryResult<ResourceReference[]> }) {
  return <section className="skill-references">
    <Typography.Title level={5}>当前引用{references.data ? ` · ${references.data.length}` : ""}</Typography.Title>
    <Typography.Paragraph type="secondary">包含固定此 Skill 已发布版本的 Agent 版本、草稿和插件版本。复制或发布新版本不会改写已有引用。</Typography.Paragraph>
    {references.isPending ? <Spin size="small"/> : references.error ? <Alert type="error" showIcon title={references.error.message}/> :
      references.data?.length ? <ul className="skill-reference-list">{references.data.map((reference) =>
        <li key={referenceLabel(reference).key}>
          <Typography.Text strong>{referenceLabel(reference).label}</Typography.Text>
          <Typography.Text type="secondary"><OrganizationScope api={api} organizationIds={reference.organizationIds} userIds={reference.userIds}/></Typography.Text>
        </li>)}</ul> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无引用"/>}
  </section>;
}

/** Shows the immutable file viewer and the Skill's lifecycle and access tabs in the shared details drawer. */
export function SkillDrawer({ api, entry, selectedId, tab, onNavigate, onClose, onUpload, onGrant, onAction, open = true }: {
  api: SkillApi; entry: SkillEntry; selectedId?: string; tab: SkillTab; onNavigate: (tab: SkillTab, version?: string) => void;
  open?: boolean; onClose: () => void; onUpload: () => void; onGrant: () => void; onAction: (action: SkillAction) => void;
}) {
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
  const versionTitle = version ? `v${version.number}` : "草稿";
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
    <code>{entry.key}</code>{artifactName !== entry.key && <> · 上传制品名 <code>{artifactName}</code></>}{definition?.description && <> · {definition.description}</>}
  </span>} status={<>
    {selected && <Tag color={state.color}>{version ? versionTitle + " · " : ""}{state.label}</Tag>}
    <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? "资源已启用" : "资源已停用"}</Tag>
    {published && entry.draft && <Tag color="warning">有待发布草稿</Tag>}
  </>} onClose={onClose} actions={<Space wrap size={8}>
    {definition && <SkillDownload api={api} key={base + ":" + draftRevision} url={skillArchiveUrl(base, draftRevision)} filename={name + ".zip"} draft={draftRevision !== undefined}>下载此版本</SkillDownload>}
    {permissions["skill.write"] && <Button onClick={onUpload}>上传覆盖</Button>}
    <Dropdown trigger={["click"]} menu={{ items: [
      ...(permissions["skill.enable"] ? [{ key: "enabled", label: entry.enabled ? "停用 Skill" : "启用 Skill", danger: entry.enabled }] : []),
      ...(permissions["skill.write"] ? [{ key: "delete", label: "删除 Skill", danger: true }] : []),
      { key: "history", label: "操作记录" },
    ], onClick: ({ key }) => key === "history" ? setHistory(true) : onAction({ type: key === "delete" ? "delete" : entry.enabled ? "disable" : "enable" }) }}>
      <Button>更多</Button>
    </Dropdown>
  </Space>}>
    <Tabs activeKey={tab} onChange={(key) => onNavigate(key as SkillTab, selected)} items={[{
      key: "files", label: "文件预览", children: definition ? <>
        {version && entry.draft && <Alert className="skill-draft-notice" showIcon type="warning" title="有待发布草稿，当前发布内容未改变。"
          action={<Button size="small" onClick={() => onNavigate("files", "draft")}>查看草稿</Button>}/>}
        <div className="skill-detail-toolbar">
          <label htmlFor="skill-version">查看版本</label>
          <Select id="skill-version" aria-label="查看 Skill 版本" value={selected} options={rows.map(({ id, version }) => ({
            value: id, label: version ? `v${version.number} · ${versionState(entry, version).label}` : "待发布草稿",
          }))} onChange={(value) => onNavigate("files", value)}/>
          <Typography.Text type="secondary">使用授权：<OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> · 不影响管理员查看</Typography.Text>
        </div>
        <div className="ms-resource-summary skill-statistics">
          <div><strong>{files.length}</strong><Typography.Text type="secondary">文件总数（含 SKILL.md）</Typography.Text></div>
          <div><strong>{byteSize(skillFileBytes(files))}</strong><Typography.Text type="secondary">原始文件大小</Typography.Text></div>
          <div><strong>{versionTitle}</strong><Typography.Text type="secondary">当前预览内容</Typography.Text></div>
        </div>
        <SkillFilesView api={api} key={`${base}:${draftRevision ?? ""}`} name={name} files={files} base={base} revision={draftRevision}/>
        <Typography.Paragraph type="secondary" className="skill-file-note">全部内容只读。Markdown 可切换渲染与原文，脚本可查看源码；可下载单个文件或整个版本。</Typography.Paragraph>
      </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可查看的文件包"/>,
    }, {
      key: "versions", label: "版本与草稿", children: <Space orientation="vertical" className="ms-full-width" size={16}>
        <Alert type="info" showIcon title="草稿、当前发布与历史版本分别保留。复制历史内容后，重新检查并发布才会切换。"/>
        <Table<VersionRow> rowKey="id" size="small" scroll={{ x: 725 }} pagination={false} dataSource={rows} columns={[
          { title: "版本 / 状态", width: 118, render: (_, { version }) => {
            const state = versionState(entry, version);
            return <><Typography.Text strong>{version ? `v${version.number}` : "待发布"}</Typography.Text>
              <div><Tag color={state.color}>{state.label}</Tag></div></>;
          } },
          { title: "内容摘要", width: 155, render: (_, { version }) => {
            const listed = skillVersionFiles(entry, version);
            return `${listed.length} 个文件 · ${byteSize(skillFileBytes(listed))}`;
          } },
          { title: "更新说明", render: (_, { version }) => <span className="skill-release-notes">{version?.notes ?? "—"}</span> },
          { title: "引用 / 发布时间", width: 135, render: (_, { version }) => version ? <>
            <div>{references.data ? `${referenceCounts.get(version.id) ?? 0} 个引用` : references.isError ? "引用读取失败" : "正在读取引用…"}</div>
            <Typography.Text type="secondary"><TableDateTime value={version.publishedAt}/></Typography.Text>
          </> : "尚未发布" },
          { title: "操作", width: 268, render: (_, item) => <Space size={4} wrap>
            <Button size="small" type="link" onClick={() => onNavigate("files", item.id)}>查看文件</Button>
            {item.version ? <>
              {permissions["skill.write"] && <Button size="small" type="link" disabled={!!item.version.withdrawnAt} onClick={() => onAction({ type: "copy", version: item.version! })}>复制为草稿</Button>}
              {permissions["skill.publish"] && <Button size="small" type="link" danger={!item.version.withdrawnAt} onClick={() => onAction({ type: item.version!.withdrawnAt ? "restore" : "withdraw", version: item.version! })}>
                {item.version.withdrawnAt ? "恢复版本" : "撤回版本"}</Button>}
            </> : <>
              {permissions["skill.publish"] && <Button size="small" type="link" onClick={() => onAction({ type: "publish" })}>检查并发布</Button>}
              {permissions["skill.write"] && <Button size="small" type="link" danger onClick={() => onAction({ type: entry.versions.length ? "discard" : "delete" })}>
                {entry.versions.length ? "丢弃草稿" : "删除未发布资源"}</Button>}
            </>}
          </Space> },
        ]}/>
        <SkillReferences api={api} references={references}/>
      </Space>,
    }, {
      key: "access", label: "授权与引用", children: <Space orientation="vertical" className="ms-full-width" size={16}>
        <Descriptions bordered size="small" column={1} items={[
          { key: "scope", label: "使用授权", children: <Space wrap><OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>{permissions["skill.grant"] && <Button type="link" size="small" onClick={onGrant}>修改授权</Button>}</Space> },
          { key: "default", label: "默认规则", children: "新资源默认无授权；查看、配置和发布不要求先授权。全部组织包含以后新增的启用组织。" },
          { key: "status", label: "资源状态", children: <><Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? "已启用" : "已停用"}</Tag>启停与授权、发布分别管理。</> },
          { key: "impact", label: "撤权影响", children: "收窄授权前列出受影响的组织、用户与受影响的引用，再由管理员确认。" },
        ]}/>
        <SkillReferences api={api} references={references}/>
      </Space>,
    }]}/>
    {history && <WorkDrawer open title={`操作记录 · ${entry.name}`} footer={null} size={660} onClose={() => setHistory(false)}>
      <ResourceHistory api={api} path={skillPath} resourceId={entry.id}/>
    </WorkDrawer>}
  </SystemResourceDrawer>;
}
