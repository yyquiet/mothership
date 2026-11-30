import { Alert, Button, Checkbox, Form, Input, Radio, Space, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationScope, ResourceReferenceList } from "@mothership/publications/web";
import type { ResourceReference } from "@mothership/publications/contracts";
import { WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry } from "../contracts";
import { isGrantReduction, knowledgeName, knowledgePath } from "./view";

/** Saves organization policy with explicit scope selection and recoverable revision conflicts. */
export function KnowledgeGrantDrawer({ api, entry: openedEntry, onClose, configured, serviceReady }: {
  api: BrowserApi; entry: KnowledgeEntry; onClose: () => void; configured: boolean; serviceReady: boolean;
}) {
  const client = useQueryClient();
  const [entry, setEntry] = useState(openedEntry);
  const [mode, setMode] = useState<"none" | "all" | "selected">(entry.organizationIds === null ? "all" : entry.organizationIds.length ? "selected" : "none");
  const [ids, setIds] = useState(entry.organizationIds ?? []);
  const [search, setSearch] = useState("");
  const [review, setReview] = useState(false);
  const [fresh, setFresh] = useState(false);
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<{ id: string; name: string; active: boolean }[]>("/api/organizations") });
  const references = useQuery({ queryKey: [knowledgePath, entry.id, "references"], staleTime: 0,
    queryFn: () => api<ResourceReference[]>(`${knowledgePath}/${entry.id}/references`) });
  const next = mode === "all" ? null : mode === "none" ? [] : ids;
  const original = openedEntry.organizationIds === null ? "all" : openedEntry.organizationIds.length ? "selected" : "none";
  const dirty = mode !== original || mode === "selected" && JSON.stringify([...ids].sort()) !== JSON.stringify([...(openedEntry.organizationIds ?? [])].sort());
  const narrowing = entry.organizationIds === null ? next !== null : next !== null && entry.organizationIds.some(id => !next.includes(id));
  const allowed = configured && (serviceReady || isGrantReduction(entry.organizationIds, next));
  const impacted = (references.data ?? []).filter(reference => next !== null && (reference.organizationIds === null
    || reference.organizationIds.some(id => !next.includes(id))));
  const reload = useMutation({ mutationFn: () => api<KnowledgeEntry>(`${knowledgePath}/${entry.id}`), onSuccess: current => {
    setEntry(current); setFresh(true); setReview(false); save.reset();
  } });
  const save = useMutation({ mutationFn: async () => {
    if (!allowed) throw new Error("服务未就绪时只能撤销现有组织授权。");
    if (narrowing && !review) { setReview(true); return false; }
    await api<KnowledgeEntry>(`${knowledgePath}/${entry.id}/organizations`, "PUT", { organizationIds: next, revision: entry.revision });
    return true;
  }, onSuccess: async saved => { if (saved) { await client.invalidateQueries({ queryKey: [knowledgePath] }); onClose(); } } });
  function changed() { setReview(false); save.reset(); }
  return <WorkDrawer open title={`组织授权 · ${knowledgeName(entry)}`} onClose={onClose} dirty={dirty}
    submitting={save.isPending || reload.isPending} onSubmit={() => save.mutate()} submitText={review ? "确认调整授权" : "保存授权"}
    submitButtonProps={{ disabled: !allowed || !dirty || organizations.isPending || organizations.isError || references.isPending || references.isError || mode === "selected" && !ids.length }}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {save.error && <Alert type="error" showIcon title={save.error.message} description="当前选择保留。修订过期时可读取最新授权，核对后再保存。"
        action={<Button onClick={() => reload.mutate()}>读取最新授权</Button>}/>}
      {(organizations.error || references.error) && <Alert type="error" showIcon title={(organizations.error ?? references.error)?.message}
        action={<Button onClick={() => { void organizations.refetch(); void references.refetch(); }}>重试读取</Button>}/>}
      {reload.error && <Alert type="error" showIcon title={reload.error.message} action={<Button onClick={() => reload.mutate()}>重试读取最新授权</Button>}/>}
      {fresh && <Alert showIcon type="warning" title="已读取最新修订，当前选择仍保留"
        description={<>当前授权：<OrganizationScope api={api} organizationIds={entry.organizationIds}/>。核对后再次保存。</>}/>}
      {!serviceReady && <Alert type="warning" showIcon title="服务未就绪，只能撤权" description="可收窄现有组织授权；增加授权需等待服务恢复。"/>}
      <Form layout="vertical" disabled={save.isPending || reload.isPending}>
        <Form.Item label="授权范围" htmlFor="knowledge-grant-mode">
          <Radio.Group id="knowledge-grant-mode" value={mode} onChange={event => { setMode(event.target.value); changed(); }}>
            <Space wrap><Radio value="none">暂不授权</Radio><Radio value="all">全部启用组织</Radio><Radio value="selected">指定组织</Radio></Space>
          </Radio.Group>
        </Form.Item>
        {mode === "selected" && <>
          <Form.Item label="查找组织" htmlFor="knowledge-grant-search"><Input id="knowledge-grant-search" value={search} allowClear
            onChange={event => setSearch(event.target.value)} placeholder="按组织名称搜索"/></Form.Item>
          <Form.Item label="组织" required>
            <div className="knowledge-organizations">{(organizations.data ?? []).filter(organization => organization.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).map(organization =>
              <Checkbox key={organization.id} checked={ids.includes(organization.id)} disabled={!organization.active && !ids.includes(organization.id)} onChange={event => {
                setIds(previous => event.target.checked ? [...previous, organization.id] : previous.filter(id => id !== organization.id)); changed();
              }}>{organization.name}{!organization.active && "（已停用）"}</Checkbox>)}
            </div>
            {!ids.length && <Typography.Text type="warning">至少选择一个组织；不授权请选择“暂不授权”。</Typography.Text>}
          </Form.Item>
        </>}
        {mode === "all" && <Typography.Paragraph type="secondary">包含当前及以后新增的启用组织。</Typography.Paragraph>}
        {mode === "none" && <Alert type="info" title="组织与成员均不可读取或检索；系统管理员仍可管理与测试。"/>}
      </Form>
      {review && <Alert showIcon type="warning" title="确认收窄授权" description={<>
        <p>失权组织的新检索、原文读取及已有连接将被拒绝。已进入对话历史的片段无法远程撤回。</p>
        <ResourceReferenceList api={api} references={impacted}/>
      </>}/>}
      <Typography.Text type="secondary">只修改平台整库只读授权，不复制资料、不改变 WeKnora 分享权限或平台启停。</Typography.Text>
    </Space>
  </WorkDrawer>;
}
