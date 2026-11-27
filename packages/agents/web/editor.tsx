import { Alert, Button, Checkbox, Form, Input, Modal, Popconfirm, Space, Tag, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { systemResourceKeyPattern, type OrganizationIds, type SystemResourceEntry } from "@mothership/publications/contracts";
import { resourceScopeLabel, type ResourcePageProps } from "@mothership/publications/web";
import type { AgentDefinition, AgentDraft } from "../contracts";
import { currentDependency, dependencyLabels, dependencyProblem, dependencyUpdates, toAgentDraft,
  type AgentDependencyCatalog, type DependencyKind, type DependencyResource } from "./dependencies";

export type AgentEntry = SystemResourceEntry<AgentDraft, AgentDefinition>;
type Fields = { key?: string; name: string; definition: AgentDraft };
const panel = { maxHeight: 220, overflowY: "auto", padding: 8 } as const;

function ResourceChoices({ kind, value = [], onChange, resources, grants, pins }: {
  kind: DependencyKind; value?: string[]; onChange?: (value: string[]) => void; resources: DependencyResource[];
  grants: OrganizationIds; pins?: Record<string, string>;
}) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLocaleLowerCase();
  const visible = resources.filter((resource) => value.includes(resource.id) || currentDependency(resource))
    .filter((resource) => [resource.name, currentDependency(resource)?.definition?.description,
      currentDependency(resource)?.definition?.url, currentDependency(resource)?.definition?.command]
      .some((item) => item?.toLocaleLowerCase().includes(term)));
  return <Space orientation="vertical" style={{ width: "100%" }}>
    <Input.Search aria-label={`搜索 ${dependencyLabels[kind]}`} placeholder="搜索名称或说明" allowClear
      value={search} onChange={(event) => setSearch(event.target.value)}/>
    <div style={panel}>
      <Space orientation="vertical" size={12} style={{ width: "100%" }}>
        {visible.length === 0 && <Typography.Text type="secondary">{term ? "没有匹配的资源" : "暂无已发布的资源"}</Typography.Text>}
        {visible.map((resource) => {
          const selected = value.includes(resource.id);
          const current = currentDependency(resource);
          const pinned = selected ? resource.versions.find(({ id }) => id === pins?.[resource.id]) : undefined;
          const version = pinned ?? current;
          const description = version?.definition?.description ?? version?.definition?.url ?? version?.definition?.command;
          const problem = version ? dependencyProblem(resource, version, grants) : "没有可用版本";
          return <Checkbox key={resource.id} checked={selected} disabled={!selected && (!current || !!dependencyProblem(resource, current, []))}
            onChange={({ target }) => onChange?.(target.checked ? [...value, resource.id] : value.filter((id) => id !== resource.id))}>
            <Space orientation="vertical" size={3}>
              <Space wrap>
                <Typography.Text strong>{resource.name}</Typography.Text>
                {version && <Tag>{pinned ? "固定 v" : "当前 v"}{version.number}</Tag>}
                <Tag>{resourceScopeLabel(resource.organizationIds)}</Tag>
                {problem && <Tag color="warning">{problem.replace(/^的/, "")}</Tag>}
              </Space>
              {description && <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>{description}</Typography.Text>}
            </Space>
          </Checkbox>;
        })}
      </Space>
    </div>
  </Space>;
}

function original(entry: AgentEntry | undefined, catalog: AgentDependencyCatalog): Fields | undefined {
  if (!entry) return undefined;
  if (entry.draft) return { key: entry.key, ...entry.draft };
  const current = entry.versions.find(({ id }) => id === entry.currentVersionId);
  return current ? { key: entry.key, name: current.name, definition: toAgentDraft(current.definition, catalog) } : undefined;
}

/** Edits Agent instructions and resource selections. Dependency pins update only on explicit confirmation. */
export function AgentEditor({ api, path, entry, catalog, onClose, onSaved }: {
  api: ResourcePageProps["api"]; path: string; entry?: AgentEntry; catalog: AgentDependencyCatalog;
  onClose: () => void; onSaved: (entry: AgentEntry, check: boolean) => void | Promise<void>;
}) {
  const [form] = Form.useForm<Fields>();
  const [initial] = useState(() => original(entry, catalog));
  const [preview, setPreview] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string>();
  const fields = Form.useWatch("definition", form);
  const updates = dependencyUpdates(initial?.definition.pins, catalog);
  const save = useMutation({
    mutationFn: async ({ values, refreshDependencies, check }: { values: Fields; refreshDependencies: boolean; check: boolean }) => {
      const { name, key, definition } = values;
      const input = { description: definition.description, instructions: definition.instructions,
        skills: definition.skills ?? [], mcp: definition.mcp ?? [], ...(refreshDependencies ? { refreshDependencies: true } : {}) };
      const updated = entry
        ? await api<AgentEntry>(`${path}/${entry.id}/draft`, "PUT", { name, definition: input, revision: entry.revision })
        : await api<AgentEntry>(path, "POST", { name, key, definition: input });
      await onSaved(updated, check);
    },
  });
  async function submit(check = false, refreshDependencies = false) {
    setLifecycleError(undefined);
    let values: Fields;
    try { values = await form.validateFields(); }
    catch { return; }
    if ((!catalog.skills && values.definition.skills?.length) || (!catalog.mcp && values.definition.mcp?.length)) {
      setLifecycleError("依赖目录暂时不可用，请稍后重试");
      return;
    }
    save.mutate({ values, refreshDependencies, check });
  }
  const grants = entry?.organizationIds === null ? null : entry?.organizationIds ?? [];
  const pending = save.isPending;
  return <Modal open title={entry ? "编辑 Agent · " + entry.name : "新建 Agent"} width={760}
    onCancel={() => { if (!pending) onClose(); }}
    footer={<Space wrap>
      <Button disabled={pending} onClick={onClose}>取消</Button>
      <Button disabled={pending} onClick={() => void submit()}>保存草稿</Button>
      <Button type="primary" loading={pending} onClick={() => void submit(true)}>检查并发布</Button>
    </Space>}>
    {save.error && <Alert type="error" showIcon title={save.error.message} className="ms-section-error"/>}
    {lifecycleError && <Alert type="error" showIcon title={lifecycleError} className="ms-section-error"/>}
    <Form<Fields> form={form} layout="vertical" initialValues={initial} onFinish={() => void submit()}>
      <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, max: 120 }]}><Input/></Form.Item>
      {!entry && <Form.Item name="key" label="资源标识" rules={[{ required: true, pattern: new RegExp(systemResourceKeyPattern),
        message: "输入 1–64 位小写字母、数字、下划线或连字符，首位为字母或数字" }]}><Input placeholder="例如 engineering-assistant"/></Form.Item>}
      <Form.Item name={["definition", "description"]} label="用途" rules={[{ required: true, whitespace: true, max: 600 }]}>
        <Input.TextArea rows={2}/>
      </Form.Item>
      <Form.Item name={["definition", "instructions"]} label="系统指令" rules={[{ required: true, whitespace: true, max: 32000 }]}>
        <Input.TextArea rows={6}/>
      </Form.Item>
      <Button type="link" onClick={() => setPreview(!preview)}>{preview ? "收起指令预览" : "预览系统指令"}</Button>
      {preview && <Typography.Paragraph className="ms-version" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {fields?.instructions || "尚未输入系统指令"}
      </Typography.Paragraph>}
      {(["skills", "mcp"] as const).map((kind) => <Form.Item key={kind} name={["definition", kind]}
        label={`${dependencyLabels[kind]} · 已选 ${fields?.[kind]?.length ?? 0} 项`}>
        <ResourceChoices kind={kind} resources={catalog[kind] ?? []} grants={grants} pins={initial?.definition.pins?.[kind]}/>
      </Form.Item>)}
      {updates.length > 0 && <Alert type="info" showIcon title="已选依赖有新版本" className="ms-section-error"
        description={<>{updates.map((item) => <div key={item}>{item}</div>)}
          <Popconfirm title="更新依赖并保存草稿？" description="为所选资源固定当前版本。发布后才生效。"
            okText="确认更新" cancelText="取消" onConfirm={() => submit(false, true)}>
            <Button type="link" disabled={pending}>更新依赖</Button>
          </Popconfirm>
        </>}/>}
      <Alert type="info" title={grants?.length === 0
        ? "当前未授权。可先发布，授权时会检查各组织能否使用全部依赖。"
        : "发布会检查当前授权范围是否被各依赖覆盖。"}/>
    </Form>
  </Modal>;
}
