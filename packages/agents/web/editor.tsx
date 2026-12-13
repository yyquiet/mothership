import { usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Checkbox, Descriptions, Form, Input, Modal, Space, Tag, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { systemResourceKeyPattern, type OrganizationIds, type SystemResourceEntry } from "@mothership/publications/contracts";
import { OrganizationScope, type ResourcePageProps } from "@mothership/publications/web";
import type { AgentDefinition, AgentDraft, AgentPins } from "../contracts";
import { currentDependency, dependencyKinds, dependencyLabels, dependencyProblem, dependencyUpdates, findVersion,
  hasUnverifiedDependencies, selectedAgentPins, toAgentDraft,
  type AgentDependencyCatalog, type DependencyKind, type DependencyResource } from "./dependencies";
import { DependencyChanges, DependencyMeta, InstructionPreview } from "./presentation";

export type AgentEntry = SystemResourceEntry<AgentDraft, AgentDefinition>;
type Api = ResourcePageProps["api"];
type Fields = { key?: string; name: string; definition: AgentDraft };

function ResourceChoices({ api, kind, value = [], onChange, resources, grants, pins, previousPins }: {
  api: Api; kind: DependencyKind; value?: string[]; onChange?: (value: string[]) => void; resources?: DependencyResource[];
  grants: OrganizationIds; pins: Record<string, string>; previousPins?: Record<string, string>;
}) {
  const [search, setSearch] = useState("");
  const name = dependencyLabels[kind];
  const term = search.trim().toLocaleLowerCase();
  const remove = (id: string) => value.filter((item) => item !== id);
  const unresolved = [...new Set([...value, ...Object.keys(pins)])].filter((id) => !resources?.some((resource) => resource.id === id));
  const rows = (resources ?? []).flatMap((resource) => {
    const selected = value.includes(resource.id);
    const current = currentDependency(resource);
    const pinned = pins[resource.id];
    const version = pinned ? resource.versions.find(({ id }) => id === pinned) : current;
    const description = version?.definition?.description ?? version?.definition?.url ?? version?.definition?.command;
    if (term && ![resource.name, description].some((field) => field?.toLocaleLowerCase().includes(term))) return [];
    return [{ resource, selected, current, pinned, version, description }];
  });
  return <section className="agent-choice-section" aria-label={`${name} 多选`}>
    <div className="agent-section-heading"><Typography.Text strong>{name} · 多选</Typography.Text>
      <Typography.Text type="secondary">已选 {value.length} 项</Typography.Text></div>
    <Input.Search aria-label={`搜索可选 ${name}`} placeholder={`搜索 ${name} 名称、说明`} allowClear
      value={search} onChange={(event) => setSearch(event.target.value)}/>
    <div className="agent-choice-list">
      {unresolved.map((id) => <Checkbox key={id} checked={value.includes(id)} className="agent-choice"
        classNames={{ label: "agent-choice-label" }}
        onChange={({ target }) => onChange?.(target.checked ? [...value, id] : remove(id))}>
        <span className="agent-choice-content"><span>
          <Typography.Text strong>{name} 固定版本不可用</Typography.Text>
          <Typography.Text type="secondary" className="agent-choice-meta">{pins[id] ?? id}</Typography.Text>
          {resources && <Typography.Text type="danger" className="agent-choice-meta">依赖资源已删除或版本不存在；取消勾选后可选择其他资源。</Typography.Text>}
        </span><Tag color="error">版本不可用</Tag></span>
      </Checkbox>)}
      {rows.map(({ resource, selected, current, pinned, version, description }) => {
        const problem = version ? dependencyProblem(resource, version, grants) : pinned ? "固定版本不存在"
          : resource.enabled ? "未发布" : "已停用";
        const previousId = previousPins?.[resource.id];
        const previous = resource.versions.find(({ id }) => id === previousId);
        const updated = selected && previous && version && previous.id !== version.id;
        const versionLabel = kind === "knowledge" && version ? "关联当前资料" : updated ? `v${previous.number} → v${version.number}`
          : version ? `${selected ? "固定 " : ""}v${version.number}` : pinned ? "版本缺失" : "未发布";
        return <Checkbox key={resource.id} checked={selected} className="agent-choice"
          classNames={{ label: "agent-choice-label" }}
          disabled={!selected && !pinned && (!current || !!dependencyProblem(resource, current, []))}
          onChange={({ target }) => onChange?.(target.checked ? [...value, resource.id] : remove(resource.id))}>
          <span className="agent-choice-content">
            <span className="agent-choice-description">
              <Typography.Text strong>{resource.name}</Typography.Text>
              {description && <Typography.Text type="secondary" className="agent-choice-meta">{description}</Typography.Text>}
              <DependencyMeta api={api} kind={kind} resource={resource} version={version} grants={grants}/>
              {problem && <Typography.Text type="danger" className="agent-choice-meta">{problem.replace(/^的/, "")}</Typography.Text>}
            </span>
            <Tag color={updated ? "success" : "default"}>{versionLabel}</Tag>
          </span>
        </Checkbox>;
      })}
      {rows.length === 0 && unresolved.length === 0 && <Typography.Text type="secondary">
        {resources ? term ? "没有匹配的资源" : "暂无资源" : "资源目录暂不可用"}
      </Typography.Text>}
    </div>
  </section>;
}

const emptyPins = (): AgentPins => ({ skills: {}, mcp: {}, knowledge: {}, extensionResources: {} });

/** Gets the candidate used by the editor and retains existing pins on re-selection. */
function editorFields(entry: AgentEntry | undefined, catalog: AgentDependencyCatalog): Fields {
  const current = entry?.versions.find(({ id }) => id === entry.currentVersionId);
  const published = current && toAgentDraft(current.definition, catalog);
  const draft = entry?.draft?.definition;
  const base = draft ?? published ?? { instructions: "", description: "", skills: [], mcp: [], knowledge: [], extensionResources: [] };
  const pins = emptyPins();
  for (const kind of dependencyKinds) pins[kind] = { ...published?.pins?.[kind], ...draft?.pins?.[kind] };
  return { key: entry?.key, name: entry?.draft?.name ?? current?.name ?? "", definition: { ...base, pins } };
}

function RevisionReview({ api, catalog, entry, onAccept }: {
  api: Api; catalog: AgentDependencyCatalog; entry: AgentEntry; onAccept: () => void;
}) {
  const candidate = editorFields(entry, catalog);
  const pins = selectedAgentPins(candidate.definition, candidate.definition.pins, catalog);
  const dependencies = dependencyKinds.flatMap((kind) => Object.values(pins[kind] ?? {}).map((id) => {
    const match = findVersion(catalog[kind] ?? [], id);
    return match ? `${dependencyLabels[kind]} · ${match.resource.name} · v${match.version.number}` : `${dependencyLabels[kind]} · ${id}`;
  }));
  return <Alert type="warning" showIcon className="ms-section-error" title="请核对最新候选"
    description={<Space orientation="vertical" size={12} className="ms-full-width">
      <Typography.Text>另一位管理员已修改此 Agent。核对服务器候选后，可以保留本次文字和所选资源，并按新修订核对固定版本后保存。</Typography.Text>
      <Descriptions size="small" column={1} title={`服务器${entry.draft ? "草稿" : "发布"} · 修订 ${entry.revision}`} items={[
        { key: "name", label: "名称", children: candidate.name },
        { key: "description", label: "简介", children: candidate.definition.description },
        { key: "instructions", label: "系统指令", children: <pre className="agent-conflict-instructions">{candidate.definition.instructions}</pre> },
        { key: "dependencies", label: "固定依赖", children: dependencies.length > 0 ?
          <ul className="agent-change-list">{dependencies.map((dependency) => <li key={dependency}>{dependency}</li>)}</ul> : "无" },
        { key: "organizations", label: "使用授权", children: <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
      ]}/>
      <Button onClick={onAccept}>已核对，保留本次输入</Button>
    </Space>}/>;
}

/** Edits Agent instructions and previews explicit dependency upgrades before saving. */
export function AgentEditor({ api, path, entry, catalog, refreshDependencies, reloadCatalog, onClose, onSaved }: {
  api: Api; path: string; entry?: AgentEntry; catalog: AgentDependencyCatalog; refreshDependencies?: boolean;
  reloadCatalog: () => Promise<void>; onClose: () => void; onSaved: (entry: AgentEntry, check: boolean) => void | Promise<void>;
}) {
  const permissions = usePermissions();
  const [form] = Form.useForm<Fields>();
  const [confirm, confirmation] = Modal.useModal();
  const [initial] = useState(() => editorFields(entry, catalog));
  const [baseEntry, setBaseEntry] = useState(entry);
  const [reviewEntry, setReviewEntry] = useState<AgentEntry>();
  const [preview, setPreview] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string>();
  const [navigationDirty, setNavigationDirty] = useState(false);
  const [closing, setClosing] = useState(false);
  const fields = Form.useWatch("definition", form) ?? initial.definition;
  const grants = baseEntry ? baseEntry.organizationIds : [];
  const baseline = baseEntry === entry ? initial : editorFields(baseEntry, catalog);
  const existing = baseline.definition.pins ?? emptyPins();
  const pins = { skills: { ...existing.skills }, mcp: { ...existing.mcp }, knowledge: { ...existing.knowledge },
    extensionResources: { ...existing.extensionResources } };
  const previousPins = { skills: { ...baseline.definition.previousPins?.skills }, mcp: { ...baseline.definition.previousPins?.mcp }, knowledge: { ...baseline.definition.previousPins?.knowledge },
    extensionResources: { ...baseline.definition.previousPins?.extensionResources } };
  const updating = refreshDependencies || !!baseline.definition.previousPins;
  for (const { kind, resourceId, versionId } of refreshDependencies ? dependencyUpdates(existing, catalog) : []) {
    previousPins[kind][resourceId] ??= existing[kind]?.[resourceId]!;
    pins[kind][resourceId] = versionId;
  }
  const selected = selectedAgentPins(fields, pins, catalog);
  const unverified = hasUnverifiedDependencies(fields, catalog);
  const issues = dependencyKinds.flatMap((kind) => catalog[kind] ? (fields[kind] ?? []).flatMap((id) => {
    const resource = catalog[kind]?.find((item) => item.id === id);
    const version = resource?.versions.find((item) => item.id === selected[kind]?.[id]);
    const problem = resource && version ? dependencyProblem(resource, version, grants) : "固定版本不可用";
    return problem ? [`${resource?.name ?? dependencyLabels[kind]} · ${problem.replace(/^的/, "")}`] : [];
  }) : []);
  const save = useMutation({
    mutationFn: async ({ values, check }: { values: Fields; check: boolean }) => {
      const { name, key, definition } = values;
      const input = { description: definition.description, instructions: definition.instructions,
        skills: definition.skills ?? [], mcp: definition.mcp ?? [], knowledge: definition.knowledge ?? [],
        extensionResources: definition.extensionResources ?? [], pins: selectedAgentPins(definition, pins, catalog),
        ...(refreshDependencies && { refreshDependencies: true }) };
      const updated = baseEntry
        ? await api<AgentEntry>(`${path}/${baseEntry.id}/draft`, "PUT", { name, definition: input, revision: baseEntry.revision })
        : await api<AgentEntry>(path, "POST", { name, key, definition: input });
      await onSaved(updated, check);
    },
  });
  const pending = save.isPending || reloading;
  const conflict = !!baseEntry && !!save.error && "status" in save.error && save.error.status === 409;
  const blocked = pending || conflict || !!reviewEntry;
  async function submit(check = false) {
    if (blocked) return;
    setLifecycleError(undefined);
    let values: Fields;
    try { values = await form.validateFields(); }
    catch { return; }
    if (hasUnverifiedDependencies(values.definition, catalog)) {
      setLifecycleError("依赖目录暂时不可用，请重新获取");
      return;
    }
    save.mutate({ values, check });
  }
  function close() {
    if (pending || closing) return;
    if (!form.isFieldsTouched()) return onClose();
    setClosing(true);
    confirm.confirm({ title: "放弃本次未保存的修改？", content: "已保存的草稿仍可在版本与草稿中查看。",
      okText: "放弃修改", cancelText: "继续编辑", okButtonProps: { danger: true }, onOk: onClose, afterClose: () => setClosing(false) });
  }
  async function reload() {
    setReloading(true);
    setLifecycleError(undefined);
    try {
      if (conflict && baseEntry) {
        const latest = await api<AgentEntry>(`${path}/${baseEntry.id}`);
        if (latest.revision !== baseEntry.revision) {
          setReviewEntry(latest);
          return;
        }
      }
      await reloadCatalog();
      save.reset();
    } catch (error) {
      setLifecycleError(error instanceof Error ? error.message : "读取资源失败，请重试");
    }
    finally { setReloading(false); }
  }
  function acceptRevision() {
    setBaseEntry(reviewEntry);
    setReviewEntry(undefined);
    save.reset();
  }
  return <WorkDrawer open dirty={false} navigationDirty={navigationDirty} navigationConfirming={closing} submitting={pending} className="agent-editor" title={baseEntry ? `${updating ? "更新依赖" : "配置 Agent"} · ${baseEntry.name}` : "新建 Agent"}
    size={820} onClose={close} closable={!pending}
    footer={<div className="agent-editor-footer">
      <Typography.Text type="secondary">所有资源均为可选项。</Typography.Text>
      <Space wrap>
        <Button disabled={pending} onClick={close}>取消</Button>
        <Button disabled={blocked} onClick={() => void submit()}>{updating ? "保存更新草稿" : "保存草稿"}</Button>
        {permissions["agent.publish"] && <Button type="primary" loading={save.isPending} disabled={blocked} onClick={() => void submit(true)}>检查并发布</Button>}
      </Space>
    </div>}>
    {confirmation}
    {reviewEntry ? <RevisionReview api={api} entry={reviewEntry} catalog={catalog} onAccept={acceptRevision}/>
      : (save.error || lifecycleError) && <Alert type="error" showIcon title={lifecycleError ?? save.error?.message} className="ms-section-error"
        action={(conflict || unverified) && <Button size="small" loading={reloading} disabled={save.isPending}
          onClick={() => void reload()}>{conflict ? "重新核对资源" : "重新获取依赖"}</Button>}/>}
    <Form<Fields> form={form} layout="vertical" initialValues={initial} onValuesChange={() => setNavigationDirty(true)} onFinish={() => void submit()} disabled={pending || !!reviewEntry}>
      <div className="agent-editor-fields">
        <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, max: 120 }]}>
          <Input placeholder="例如研发助手"/>
        </Form.Item>
        <Form.Item name="key" label="资源标识" extra="创建后固定" rules={entry ? undefined : [
          { required: true, pattern: new RegExp(systemResourceKeyPattern),
            message: "输入 1–64 位小写字母、数字、下划线或连字符，首位为字母或数字" },
        ]}><Input readOnly={!!entry} placeholder="例如 engineering-assistant"/></Form.Item>
      </div>
      <Form.Item name={["definition", "description"]} label="简介 / 适用场景" rules={[{ required: true, whitespace: true, max: 600 }]}>
        <Input placeholder="简要说明适用任务"/>
      </Form.Item>
      <Form.Item name={["definition", "instructions"]} label="系统指令" rules={[{ required: true, whitespace: true, max: 32000 }]}
        extra={<Space wrap>支持 Markdown 书写和只读预览。
          <Button type="link" size="small" onClick={() => setPreview(!preview)}>{preview ? "收起指令预览" : "预览系统指令"}</Button>
        </Space>}>
        <Input.TextArea rows={5}/>
      </Form.Item>
      {preview && <InstructionPreview instructions={fields.instructions}/>}
      <Alert type="info" title="模型跟随 DSH 当前选择。下方多选决定此 Agent 的系统资源范围；知识库读取上游当前资料。"/>
      {updating && <Alert type="info" title="本次更新预览" description={<DependencyChanges previousPins={previousPins} pins={selected} catalog={catalog}/>}/>}
      {dependencyKinds.map((kind) => <Form.Item key={kind} name={["definition", kind]}
        rules={[{ type: "array", max: kind === "skills" ? 32 : 16, message: `最多选择 ${kind === "skills" ? 32 : 16} 项` }]}>
        <ResourceChoices api={api} kind={kind} resources={catalog[kind]} grants={grants} pins={pins[kind] ?? {}} previousPins={previousPins[kind]}/>
      </Form.Item>)}
      {issues.length > 0 && <Alert type="warning" title="请核对固定依赖与授权范围" description={<>
        <ul className="agent-change-list">{[...new Set(issues)].map((issue) => <li key={issue}>{issue}</li>)}</ul>
        <div>授权范围不足时仍可发布，使用时必须同时获得全部依赖授权。</div>
      </>}/>}
      {unverified && <Alert type="warning" title="依赖目录暂不可用，无法核对完整的授权覆盖"/>}
      {!issues.length && !unverified && <Alert type="info" title={grants?.length === 0 && !baseEntry?.userIds?.length
        ? "当前无授权，可先发布，授权时再检查目标组织的依赖覆盖。"
        : "发布时将核对组织与个人的依赖授权。"}/>}
    </Form>
  </WorkDrawer>;
}
