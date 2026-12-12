import { Alert, Button, Input, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationGrantDrawer, OrganizationScope, type ResourcePageProps } from "@mothership/publications/web";
import { usePermissions, PageHeader } from "@mothership/ui";
import type { McpTestReport } from "../contracts";
import { McpEditor } from "./config";
import { currentMcpVersion, type McpEntry } from "./config-fields";
import { McpDetail, runtimeLabel } from "./detail";
import { McpActionDialog, mcpLifecycleConfirmation, type McpConfirmation } from "./actions";
import "./mcp.css";

const path = "/api/mcp";
type Summary = { versionId: string; sessions: number; state: McpTestReport["state"] | null };

/** Lists platform-managed MCP services and opens independent configuration and grant editors. */
export function McpPage({ api }: Pick<ResourcePageProps, "api">) {
  const permissions = usePermissions();
  const client = useQueryClient();
  const entries = useQuery({ queryKey: [path], queryFn: () => api<McpEntry[]>(path) });
  const summaries = useQuery({ queryKey: [path, "runtime-summary"], queryFn: () => api<Summary[]>(path + "/runtime-summary"),
    refetchInterval: 15_000 });
  const stats = new Map(summaries.data?.map(item => [item.versionId, item]));
  const [search, setSearch] = useState("");
  const [show, select] = useState<{ id: string; draft: boolean; generation: number }>();
  const [editor, setEditor] = useState<{ entry?: McpEntry }>(), [grantId, setGrantId] = useState<string>();
  const [pending, setPending] = useState<{ entry: McpEntry; action: McpConfirmation }>();
  const change = useMutation({ mutationFn: (action: McpConfirmation) => api(action.url, action.method, {
    revision: action.revision, ...(action.enabled !== undefined ? { enabled: action.enabled } : {}),
  }), onSuccess: async () => {
    await client.invalidateQueries({ queryKey: [path] });
    setPending(undefined);
  } });
  const ask = (entry: McpEntry, action: "toggle" | "delete") => {
    change.reset();
    setPending({ entry, action: mcpLifecycleConfirmation(entry, action) });
  };
  const selected = entries.data?.find(entry => entry.id === show?.id);
  const visible = (entries.data ?? []).filter(entry => {
    const terms = [entry.key, entry.name, entry.draft?.name, ...currentMcpVersion(entry)?.definition.tools.map(tool => tool.name) ?? []];
    return terms.some(term => term?.toLowerCase().includes(search.toLowerCase().trim()));
  });
  const saved = (value: McpEntry) => {
    client.setQueryData<McpEntry[]>([path], prior => [...(prior ?? []).filter(entry => entry.id !== value.id), value].sort((a, b) => a.key.localeCompare(b.key)));
    void client.invalidateQueries({ queryKey: [path] });
  };
  return <section className="ms-page">
    <PageHeader title="MCP" description="在线配置 HTTP 或 stdio 服务，验证工具发现后发布。"
      extra={permissions["mcp.write"] && <Button type="primary" onClick={() => setEditor({})}>新增 MCP</Button>}/>
    <Space wrap className="ms-toolbar"><Input.Search aria-label="搜索 MCP" placeholder="搜索名称、标识、工具" allowClear value={search} onChange={e => setSearch(e.target.value)}/>
      <Typography.Text type="secondary">连接和服务凭据由平台统一托管。</Typography.Text></Space>
    {entries.error && <Alert type="error" showIcon title={entries.error.message} action={<Button onClick={() => void entries.refetch()}>重试</Button>}/>}
    <Table<McpEntry> rowKey="id" dataSource={visible} scroll={{ x: 880 }} loading={entries.isPending}
      locale={{ emptyText: search ? "没有匹配的 MCP" : "暂无 MCP" }} columns={[
        { title: "名称 / 标识", width: 188, render: (_, entry) => <div className="ms-mcp-name"><Button type="link"
          onClick={() => select({ id: entry.id, draft: false, generation: 0 })}>{entry.name}</Button><Typography.Text type="secondary">{entry.key}</Typography.Text></div> },
        { title: "连接类型", width: 84, render: (_, entry) => {
          const state = currentMcpVersion(entry)?.definition ?? entry.draft?.definition;
          return state?.transport === "http" ? "HTTP" : state?.transport === "stdio" ? "stdio" : "待配置";
        } },
        { title: "工具", width: 75, render: (_, entry) => currentMcpVersion(entry) ? `${currentMcpVersion(entry)!.definition.tools.length} 个` : "待发布" },
        { title: "使用授权", width: 115, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: "发布 / 运行", width: 200, render: (_, entry) => {
          const current = currentMcpVersion(entry), runtime = current && stats.get(current.id);
          return <Space wrap size={4}>{current ? <Tag color={current.withdrawnAt ? "warning" : "success"}>{current.withdrawnAt ? "已撤回" : "当前发布"} v{current.number}</Tag> : <Tag>未发布</Tag>}
            {entry.draft && <Tag color="warning">有草稿</Tag>}{!entry.enabled && <Tag>已停用</Tag>}
            {current && (runtime ? runtimeLabel(runtime.state, runtime.sessions) : <Tag>运行状态未检查</Tag>)}</Space>;
        } },
        { title: "操作", width: 165, fixed: "right", render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => select({ id: entry.id, draft: false, generation: 0 })}>查看</Button>
          {permissions["mcp.write"] && <Button type="link" onClick={() => setEditor({ entry })}>编辑</Button>}{permissions["mcp.grant"] && <Button type="link" onClick={() => setGrantId(entry.id)}>授权</Button>}
          {permissions["mcp.enable"] && <Button type="link" danger={entry.enabled} onClick={() => ask(entry, "toggle")}>{entry.enabled ? "停用" : "启用"}</Button>}
          {permissions["mcp.write"] && <Button type="link" danger onClick={() => ask(entry, "delete")}>删除</Button>}
        </Space> },
      ]}/>
    {selected && show && <McpDetail open={!editor && !grantId} key={selected.id} generation={show.generation} api={api} entry={selected} previewDraft={show.draft} close={() => select(undefined)}
      edit={() => setEditor({ entry: selected })} grant={() => setGrantId(selected.id)}/>}
    {editor && <McpEditor api={api} entry={editor.entry} path={path} onClose={() => setEditor(undefined)} onSaved={saved}
      onPreview={entry => { select(prior => ({ id: entry.id, draft: true, generation: (prior?.generation ?? 0) + 1 })); setEditor(undefined); }}/>}
    <OrganizationGrantDrawer api={api} path={path} entry={entries.data?.find(entry => entry.id === grantId)} open={!!grantId}
      onClose={() => setGrantId(undefined)} onSaved={saved} checkImpact={(entry, organizationIds, userIds) => api(`${path}/${entry.id}/impact`, "POST", { organizationIds, userIds, revision: entry.revision })}/>
    {pending && <McpActionDialog api={api} {...pending} working={change.isPending} error={change.error}
      onClose={() => setPending(undefined)} onConfirm={() => change.mutate(pending.action)}/>}
  </section>;
}
