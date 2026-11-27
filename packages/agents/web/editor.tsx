import { Alert, Button, Checkbox, Form, Input, Modal, Space, Tag, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { systemResourceKeyPattern, type OrganizationIds, type SystemResourceEntry } from "@mothership/publications/contracts";
import { type ResourcePageProps } from "@mothership/publications/web";
import type { AgentDefinition, AgentDraft, AgentPins } from "../contracts";
import { currentDependency, dependencyKinds, dependencyLabels, dependencyProblem, dependencyUpdates, selectedAgentPins, toAgentDraft,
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
        </span><Tag color="error">版本不可用</Tag></span>
      </Checkbox>)}
      {rows.map(({ resource, selected, current, pinned, version, description }) => {
        const problem = version ? dependencyProblem(resource, version, grants) : pinned ? "固定版本不存在"
          : resource.enabled ? "未发布" : "已停用";
        const previousId = previousPins?.[resource.id];
        const previous = resource.versions.find(({ id }) => id === previousId);
        const updated = selected && previous && version && previous.id !== version.id;
        const versionLabel = updated ? `v${previous.number} → v${version.number}`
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

const emptyPins = (): AgentPins => ({ skills: {}, mcp: {} });

/** Gets the candidate used by the editor and retains existing pins on re-selection. */
function editorFields(entry: AgentEntry | undefined, catalog: AgentDependencyCatalog): Fields {
  const current = entry?.versions.find(({ id }) => id === entry.currentVersionId);
  const published = current && toAgentDraft(current.definition, catalog);
  const draft = entry?.draft?.definition;
  const base = draft ?? published ?? { instructions: "", description: "", skills: [], mcp: [] };
  const pins = emptyPins();
  for (const kind of dependencyKinds) pins[kind] = { ...published?.pins?.[kind], ...draft?.pins?.[kind] };
  return { key: entry?.key, name: entry?.draft?.name ?? current?.name ?? "", definition: { ...base, pins } };
}

/** Edits Agent instructions and previews explicit dependency upgrades before saving. */
export function AgentEditor({ api, path, entry, catalog, refreshDependencies, reloadCatalog, onClose, onSaved }: {
  api: Api; path: string; entry?: AgentEntry; catalog: AgentDependencyCatalog; refreshDependencies?: boolean;
  reloadCatalog: () => Promise<void>; onClose: () => void; onSaved: (entry: AgentEntry, check: boolean) => void | Promise<void>;
}) {
  const [form] = Form.useForm<Fields>();
  const [confirm, confirmation] = Modal.useModal();
  const [initial] = useState(() => editorFields(entry, catalog));
  const [preview, setPreview] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string>();
  const fields = Form.useWatch("definition", form) ?? initial.definition;
  const grants = entry ? entry.organizationIds : [];
  const existing = initial.definition.pins ?? emptyPins();
  const pins = { skills: { ...existing.skills }, mcp: { ...existing.mcp } };
  const previousPins = { skills: { ...initial.definition.previousPins?.skills }, mcp: { ...initial.definition.previousPins?.mcp } };
  const updating = refreshDependencies || !!initial.definition.previousPins;
  for (const { kind, resourceId, versionId } of refreshDependencies ? dependencyUpdates(existing, catalog) : []) {
    previousPins[kind][resourceId] ??= existing[kind][resourceId]!;
    pins[kind][resourceId] = versionId;
  }
  const selected = selectedAgentPins(fields, pins, catalog);
  const issues = dependencyKinds.flatMap((kind) => (fields[kind] ?? []).flatMap((id) => {
    const resource = catalog[kind]?.find((item) => item.id === id);
    const version = resource?.versions.find((item) => item.id === selected[kind][id]);
    const problem = resource && version ? dependencyProblem(resource, version, grants) : "固定版本不可用";
    return problem ? [`${resource?.name ?? dependencyLabels[kind]} · ${problem.replace(/^的/, "")}`] : [];
  }));
  const save = useMutation({
    mutationFn: async ({ values, check }: { values: Fields; check: boolean }) => {
      const { name, key, definition } = values;
      const input = { description: definition.description, instructions: definition.instructions,
        skills: definition.skills ?? [], mcp: definition.mcp ?? [], pins: selectedAgentPins(definition, pins, catalog),
        ...(refreshDependencies && { refreshDependencies: true }) };
      const updated = entry
        ? await api<AgentEntry>(`${path}/${entry.id}/draft`, "PUT", { name, definition: input, revision: entry.revision })
        : await api<AgentEntry>(path, "POST", { name, key, definition: input });
      await onSaved(updated, check);
    },
  });
  const pending = save.isPending || reloading;
  async function submit(check = false) {
    setLifecycleError(undefined);
    let values: Fields;
    try { values = await form.validateFields(); }
    catch { return; }
    if (dependencyKinds.some((kind) => !catalog[kind] && values.definition[kind]?.length)) {
      setLifecycleError("依赖目录暂时不可用，请重新获取");
      return;
    }
    save.mutate({ values, check });
  }
  function close() {
    if (pending) return;
    if (!form.isFieldsTouched()) return onClose();
    confirm.confirm({ title: "放弃本次未保存的修改？", content: "已保存的草稿仍可在版本与草稿中查看。",
      okText: "放弃修改", cancelText: "继续编辑", okButtonProps: { danger: true }, onOk: onClose });
  }
  async function reload() {
    setReloading(true);
    setLifecycleError(undefined);
    save.reset();
    try { await reloadCatalog(); }
    finally { setReloading(false); }
  }
  return <Modal open className="agent-editor" title={entry ? `${updating ? "更新依赖" : "配置 Agent"} · ${entry.name}` : "新建 Agent"}
    width={820} onCancel={close} closable={!pending}
    footer={<div className="agent-editor-footer">
      <Typography.Text type="secondary">Skill 和 MCP 均为可选项。</Typography.Text>
      <Space wrap>
        <Button disabled={pending} onClick={close}>取消</Button>
        <Button disabled={pending} onClick={() => void submit()}>{updating ? "保存更新草稿" : "保存草稿"}</Button>
        <Button type="primary" loading={save.isPending} disabled={reloading} onClick={() => void submit(true)}>检查并发布</Button>
      </Space>
    </div>}>
    {confirmation}
    {(save.error || lifecycleError) && <Alert type="error" showIcon title={lifecycleError ?? save.error?.message} className="ms-section-error"
      action={<Button size="small" disabled={pending} onClick={() => void reload()}>重新获取依赖</Button>}/>}
    <Form<Fields> form={form} layout="vertical" initialValues={initial} onFinish={() => void submit()} disabled={pending}>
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
      <Alert type="info" title="模型始终跟随 DSH 当前选择。下方多选决定 Agent 加载的系统 Skill 和 MCP。"/>
      {updating && <Alert type="info" title="本次更新预览" description={<DependencyChanges previousPins={previousPins} pins={selected} catalog={catalog}/>}/>}
      {dependencyKinds.map((kind) => <Form.Item key={kind} name={["definition", kind]}
        rules={[{ type: "array", max: kind === "skills" ? 32 : 16, message: `最多选择 ${kind === "skills" ? 32 : 16} 项` }]}>
        <ResourceChoices api={api} kind={kind} resources={catalog[kind]} grants={grants} pins={pins[kind]} previousPins={previousPins[kind]}/>
      </Form.Item>)}
      {issues.length ? <Alert type="warning" title="发布前需处理依赖" description={<>
        <ul className="agent-change-list">{[...new Set(issues)].map((issue) => <li key={issue}>{issue}</li>)}</ul>
        <div>可以先保存草稿。</div>
      </>}/> : <Alert type="info" title={grants?.length === 0
        ? "当前无授权，可先发布，授权时再检查目标组织的依赖覆盖。"
        : "所选依赖覆盖当前目标组织。发布时将再次检查。"}/>}
    </Form>
  </Modal>;
}
