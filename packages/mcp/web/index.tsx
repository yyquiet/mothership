import { useT } from "@mothership/ui/i18n";
import { Alert, Button, Input, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationGrantDrawer, OrganizationScope, type ResourcePageProps } from "@mothership/publications/web";
import { FailureText, usePermissions, PageHeader } from "@mothership/ui";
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
  const t = useT();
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
    <PageHeader title="MCP" description={t("mcp.configureHttpOrStdioServicesVerify")}
      extra={permissions["mcp.write"] && <Button type="primary" onClick={() => setEditor({})}>{t("mcp.addMcp")}</Button>}/>
    <Space wrap className="ms-toolbar"><Input.Search aria-label={t("mcp.searchMcp")} placeholder={t("mcp.searchNameKeyOrTool")} allowClear value={search} onChange={e => setSearch(e.target.value)}/>
      <Typography.Text type="secondary">{t("mcp.thePlatformManagesConnectionsAndCredentials")}</Typography.Text></Space>
    {entries.error && <Alert type="error" showIcon title={<FailureText failure={entries.error}/>} action={<Button onClick={() => void entries.refetch()}>{t("common.retry")}</Button>}/>}
    {summaries.error && <Alert type="warning" showIcon title={<FailureText failure={summaries.error}/>}/>}
    <Table<McpEntry> rowKey="id" dataSource={visible} scroll={{ x: 880 }} loading={entries.isPending}
      locale={{ emptyText: search ? t("mcp.noMatchingMcpServices") : t("mcp.noMcpServices") }} columns={[
        { title: t("common.nameAndKey"), width: 188, render: (_, entry) => <div className="ms-mcp-name"><Button type="link"
          onClick={() => select({ id: entry.id, draft: false, generation: 0 })}>{entry.name}</Button><Typography.Text type="secondary">{entry.key}</Typography.Text></div> },
        { title: t("mcp.connectionType"), width: 84, render: (_, entry) => {
          const state = currentMcpVersion(entry)?.definition ?? entry.draft?.definition;
          return state?.transport === "http" ? "HTTP" : state?.transport === "stdio" ? "stdio" : t("mcp.needsSetup");
        } },
        { title: t("mcp.tools2"), width: 75, render: (_, entry) => currentMcpVersion(entry) ? t("mcp.totalCount", { value: currentMcpVersion(entry)!.definition.tools.length }) : t("common.pendingRelease") },
        { title: t("common.access"), width: 115, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: t("mcp.releaseRuntime"), width: 200, render: (_, entry) => {
          const current = currentMcpVersion(entry), runtime = current && stats.get(current.id);
          return <Space wrap size={4}>{current ? <Tag color={current.withdrawnAt ? "warning" : "success"}>{current.withdrawnAt ? t("common.withdrawn") : t("common.currentRelease")} v{current.number}</Tag> : <Tag>{t("common.unpublished")}</Tag>}
            {entry.draft && <Tag color="warning">{t("mcp.draftAvailable")}</Tag>}{!entry.enabled && <Tag>{t("common.disabled")}</Tag>}
            {current && (runtime ? runtimeLabel(runtime.state, runtime.sessions) : <Tag>{t("mcp.runtimeUnchecked")}</Tag>)}</Space>;
        } },
        { title: t("common.actions"), width: 165, fixed: "right", render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => select({ id: entry.id, draft: false, generation: 0 })}>{t("common.view")}</Button>
          {permissions["mcp.write"] && <Button type="link" onClick={() => setEditor({ entry })}>{t("common.edit")}</Button>}{permissions["mcp.grant"] && <Button type="link" onClick={() => setGrantId(entry.id)}>{t("common.access2")}</Button>}
          {permissions["mcp.enable"] && <Button type="link" danger={entry.enabled} onClick={() => ask(entry, "toggle")}>{entry.enabled ? t("common.disable") : t("common.enable")}</Button>}
          {permissions["mcp.write"] && <Button type="link" danger onClick={() => ask(entry, "delete")}>{t("common.delete")}</Button>}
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
