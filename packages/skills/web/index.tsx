import { Alert, Button, Drawer, Empty, Input, Modal, Select, Space, Spin, Table, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ResourceDependencyImpact, ResourceImpactProposal, SystemResourceEntry, SystemVersion } from "@mothership/publications/contracts";
import { DependencyImpactList, OrganizationGrantModal, resourceScopeLabel, type ResourcePageProps } from "@mothership/publications/web";
import { PageHeader, TableDateTime } from "@mothership/ui";
import { isSkillManifest, type SkillDefinition, type SkillImportResult, type SkillManifest } from "../contracts";
import { SkillFilesView } from "./file-preview";
import { byteSize, displayFiles } from "./files";
import { SkillUploadModal } from "./upload";
import "./skills.css";

const path = "/api/skills";
type Api = ResourcePageProps["api"];
type SkillEntry = SystemResourceEntry<SkillManifest, SkillDefinition>;
type Version = SystemVersion<SkillDefinition>;

type Action =
  | { type: "publish" | "enable" | "disable" | "delete" }
  | { type: "withdraw" | "restore"; version: Version };

function current(entry: SkillEntry) {
  return entry.versions.find(({ id }) => id === entry.currentVersionId);
}

function legacyName(entry: SkillEntry, version: Version) {
  return "enterprise-" + entry.key + "-v" + version.number;
}

function versionFiles(entry: SkillEntry, version?: Version) {
  if (version) return displayFiles(version.definition, legacyName(entry, version));
  return entry.draft?.definition.files ?? [];
}

function versionLabel(entry: SkillEntry, version: Version) {
  return "v" + version.number + (version.id === entry.currentVersionId ? " · 当前发布" : " · 历史版本") +
    (version.withdrawnAt ? " · 已撤回" : "");
}

function ReleaseStatus({ entry }: { entry: SkillEntry }) {
  const published = current(entry);
  const state = !entry.enabled ? { label: "已停用", color: "default" } :
    !published ? { label: "待发布", color: "default" } :
    published.withdrawnAt ? { label: "当前版本已撤回", color: "warning" } : { label: "已发布", color: "success" };
  return <Space wrap size={4}>
    <Tag color={state.color}>{state.label}</Tag>
    {published && entry.draft && <Tag color="warning">有更新草稿</Tag>}
  </Space>;
}

async function readImpact(api: Api, entry: SkillEntry, proposed: ResourceImpactProposal) {
  return api<ResourceDependencyImpact[]>(`${path}/${entry.id}/impact`, "POST", { ...proposed, revision: entry.revision });
}

const actionTitle = {
  publish: "发布草稿", enable: "启用 Skill", disable: "停用 Skill", delete: "删除未发布草稿",
  withdraw: "撤回版本", restore: "恢复版本",
} as const;

function SkillActionDialog({ api, entry, action, onClose, onSuccess }: {
  api: Api; entry: SkillEntry; action: Action; onClose: () => void; onSuccess: (action: Action, versionId?: string) => void | Promise<void>;
}) {
  const proposed = action.type === "disable" ? { enabled: false } :
    action.type === "withdraw" ? { withdrawnVersionId: action.version.id } : null;
  const impacts = useQuery({
    queryKey: ["skill-impact", entry.id, entry.revision, proposed],
    enabled: proposed !== null,
    queryFn: () => readImpact(api, entry, proposed!),
  });
  const update = useMutation({
    mutationFn: async () => {
      const url = path + "/" + entry.id;
      const revision = { revision: entry.revision };
      switch (action.type) {
        case "publish": return (await api<Version>(url + "/publish", "POST", revision)).id;
        case "enable":
        case "disable": await api(url + "/enabled", "PATCH", { ...revision, enabled: action.type === "enable" }); break;
        case "delete": await api(url + "/draft", "DELETE", revision); break;
        case "withdraw": await api(url + "/versions/" + action.version.id, "DELETE", revision); break;
        case "restore": await api(url + "/versions/" + action.version.id + "/restore", "POST", revision); break;
      }
      return undefined;
    },
    onSuccess: async (versionId) => { await onSuccess(action, versionId); onClose(); },
  });
  const error = update.error ?? impacts.error;
  const danger = ["disable", "withdraw", "delete"].includes(action.type);
  const label = actionTitle[action.type] + ("version" in action ? " · v" + action.version.number : "");
  return <Modal open title={label} okText={actionTitle[action.type]} confirmLoading={update.isPending}
    okButtonProps={{ danger, disabled: !!proposed && (impacts.isPending || impacts.isError) }}
    onOk={() => update.mutate()} onCancel={() => { if (!update.isPending) onClose(); }}>
    <Space orientation="vertical" size={12} style={{ width: "100%" }}>
      <Typography.Text>{entry.name}</Typography.Text>
      {action.type === "publish" && <Typography.Text type="secondary">发布后，草稿将成为当前版本。已授权的组织在工作台同步后可使用。</Typography.Text>}
      {action.type === "delete" && <Typography.Text type="secondary">删除后无法恢复该草稿。</Typography.Text>}
      {proposed && (impacts.isPending ? <Spin size="small"/> : impacts.data?.length
        ? <DependencyImpactList api={api} impacts={impacts.data}/>
        : impacts.isSuccess && <Typography.Text type="secondary">没有受此操作影响的 Agent。</Typography.Text>)}
      {error && <Alert type="error" showIcon title={error.message}/>}
    </Space>
  </Modal>;
}

function SkillDrawer({ entry, selectedId, onSelect, onClose, onUpload, onGrant, onAction }: {
  entry: SkillEntry; selectedId?: string; onSelect: (id: string) => void; onClose: () => void;
  onUpload: () => void; onGrant: () => void; onAction: (action: Action) => void;
}) {
  const [tab, setTab] = useState("files");
  const selected = selectedId === "draft" && entry.draft ? "draft" :
    entry.versions.find(({ id }) => id === selectedId)?.id ?? current(entry)?.id ?? (entry.draft ? "draft" : undefined);
  const version = entry.versions.find(({ id }) => id === selected);
  const definition = selected === "draft" ? entry.draft?.definition : version?.definition;
  const files = versionFiles(entry, version);
  const name = definition && isSkillManifest(definition) ? definition.name : version ? legacyName(entry, version) : entry.key;
  const base = `${path}/${entry.id}/${selected === "draft" ? "draft" : "versions/" + selected}`;
  const options = [
    ...(entry.draft ? [{ value: "draft", label: "待发布草稿" }] : []),
    ...entry.versions.map((item) => ({ value: item.id, label: versionLabel(entry, item) })),
  ];
  return <Drawer open title={entry.name} onClose={onClose} size={976} className="skill-drawer">
    <Space orientation="vertical" size={18} className="skill-detail">
      <Space orientation="vertical" size={4}>
        <Space wrap size={8}><ReleaseStatus entry={entry}/><Tag>{resourceScopeLabel(entry.organizationIds)}</Tag>
          {definition && !isSkillManifest(definition) && <Tag>旧文本版本</Tag>}</Space>
        {definition && <Typography.Paragraph className="skill-description">{definition.description}</Typography.Paragraph>}
      </Space>
      <Space wrap size={8}>
        {entry.draft && <Button type="primary" onClick={() => onAction({ type: "publish" })}>发布草稿</Button>}
        <Button onClick={onUpload}>上传覆盖</Button><Button onClick={onGrant}>授权</Button>
        <Button danger={entry.enabled} onClick={() => onAction({ type: entry.enabled ? "disable" : "enable" })}>{entry.enabled ? "停用" : "启用"}</Button>
        {entry.draft && !entry.versions.length && <Button danger onClick={() => onAction({ type: "delete" })}>删除草稿</Button>}
      </Space>
      <Tabs activeKey={tab} onChange={setTab} items={[{
        key: "files", label: "文件包", children: definition ? <>
          <div className="skill-detail-toolbar">
            <Select aria-label="查看 Skill 版本" value={selected} options={options} onChange={onSelect}/>
            <Typography.Text type="secondary">{files.length} 个文件 · {byteSize(files.reduce((sum, file) => sum + file.size, 0))}</Typography.Text>
            <Button href={base + "/archive"}>下载 ZIP</Button>
          </div>
          <SkillFilesView key={base} name={name} files={files} base={base}/>
        </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可查看的文件包"/>,
      }, {
        key: "versions", label: "版本历史", children: <Table<Version> rowKey="id" size="small" scroll={{ x: 540 }}
          pagination={false} dataSource={entry.versions} columns={[
            { title: "版本", render: (_, item) => versionLabel(entry, item) },
            { title: "文件", width: 145, render: (_, item) => {
              const listed = versionFiles(entry, item);
              return listed.length + " 个 · " + byteSize(listed.reduce((sum, file) => sum + file.size, 0));
            } },
            { title: "发布时间", dataIndex: "publishedAt", width: 118, render: (stamp: string) => <TableDateTime value={stamp}/> },
            { title: "操作", fixed: "right", width: 134, render: (_, item) => <Space size={8} wrap>
              <Button type="link" onClick={() => { onSelect(item.id); setTab("files"); }}>查看文件</Button>
              <Button type="link" danger={!item.withdrawnAt} onClick={() => onAction({ type: item.withdrawnAt ? "restore" : "withdraw", version: item })}>
                {item.withdrawnAt ? "恢复" : "撤回"}
              </Button>
            </Space> },
          ]}/>,
      }]}/>
    </Space>
  </Drawer>;
}

/** Lists platform Skills and opens their upload, version details and independent grant controls. */
export function SkillsPage({ api }: { api: Api }) {
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [shownId, setShownId] = useState<string>();
  const [versionId, setVersionId] = useState<string>();
  const [upload, setUpload] = useState<true | SkillEntry>();
  const [grant, setGrant] = useState<SkillEntry>();
  const [pending, setPending] = useState<{ entry: SkillEntry; action: Action }>();
  const entries = useQuery({ queryKey: [path], queryFn: () => api<SkillEntry[]>(path) });
  const shown = entries.data?.find(({ id }) => id === shownId);
  const filter = search.trim().toLocaleLowerCase();
  const visible = (entries.data ?? []).filter((entry) =>
    [entry.name, entry.key, entry.draft?.definition.description, current(entry)?.definition.description]
      .some((value) => value?.toLocaleLowerCase().includes(filter)));
  const reload = () => client.invalidateQueries({ queryKey: [path] });
  async function imported(results: SkillImportResult[]) {
    await reload();
    const opened = results.find((item) => item.status !== "failed" && item.resourceId === shownId);
    if (opened) setVersionId("draft");
  }
  return <section className="ms-page">
    <PageHeader title="Skill" description="上传完整文件包，管理发布版本和组织授权。"/>
    <div className="ms-toolbar">
      <Button type="primary" onClick={() => setUpload(true)}>上传 Skill</Button>
      <Input aria-label="搜索 Skill" placeholder="搜索名称、标识或简介" allowClear value={search}
        onChange={(event) => setSearch(event.target.value)} className="skill-search"/>
    </div>
    {entries.error && <Alert type="error" showIcon title={entries.error.message}/>}
    <Table<SkillEntry> rowKey="id" dataSource={visible} loading={entries.isPending} scroll={{ x: 690 }}
      pagination={{ hideOnSinglePage: true }} columns={[
        { title: "名称", render: (_, entry) => <><Typography.Text strong className="skill-break">{entry.name}</Typography.Text>
          {entry.key !== entry.name && <small className="ms-cell-note skill-break">{entry.key}</small>}</> },
        { title: "当前版本", width: 96, render: (_, entry) => { const release = current(entry); return release ? "v" + release.number : "—"; } },
        { title: "文件包", width: 145, render: (_, entry) => {
          const files = versionFiles(entry, current(entry));
          return files.length ? files.length + " 个 · " + byteSize(files.reduce((sum, file) => sum + file.size, 0)) : "—";
        } },
        { title: "组织授权", width: 127, render: (_, entry) => resourceScopeLabel(entry.organizationIds) },
        { title: "发布状态", width: 140, render: (_, entry) => <ReleaseStatus entry={entry}/> },
        { title: "操作", width: 178, fixed: "right", render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => { setShownId(entry.id); setVersionId(undefined); }}>查看</Button>
          <Button type="link" onClick={() => setUpload(entry)}>上传覆盖</Button>
          <Button type="link" onClick={() => setGrant(entry)}>授权</Button>
        </Space> },
      ]}/>
    {shown && <SkillDrawer key={"details:" + shown.id} entry={shown} selectedId={versionId} onSelect={setVersionId}
      onClose={() => setShownId(undefined)} onUpload={() => setUpload(shown)} onGrant={() => setGrant(shown)}
      onAction={(action) => setPending({ entry: shown, action })}/>}
    {upload && <SkillUploadModal key={"upload:" + (upload === true ? "new" : upload.id)} api={api} path={path} target={upload === true ? undefined : upload}
      onClose={() => setUpload(undefined)} onImported={imported}/>}
    <OrganizationGrantModal api={api} path={path} entry={grant} open={!!grant} onClose={() => setGrant(undefined)} onSaved={reload}
      checkImpact={(entry, organizationIds) => readImpact(api, entry, { organizationIds })}/>
    {pending && <SkillActionDialog api={api} {...pending} onClose={() => setPending(undefined)} onSuccess={async (action, published) => {
      await reload();
      if (action.type === "delete") setShownId(undefined);
      if (published) setVersionId(published);
    }}/>}
  </section>;
}
