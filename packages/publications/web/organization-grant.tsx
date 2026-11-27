import { Alert, Button, Form, Modal, Radio, Select, Space, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { OrganizationIds, ResourceDependencyImpact } from "../contracts";
import type { ResourcePageProps } from "./index";

export type OrganizationGrantEntry = { id: string; name: string; organizationIds: OrganizationIds; revision: number };
type Organization = { id: string; name: string; active: boolean };
type Mode = "none" | "all" | "selected";

type GrantProps<Entry extends OrganizationGrantEntry> = {
  api: ResourcePageProps["api"];
  path: string;
  entry?: Entry | null;
  open: boolean;
  onClose: () => void;
  onSaved?: (entry: Entry) => void | Promise<void>;
  checkImpact?: (entry: Entry, organizationIds: OrganizationIds) => Promise<ResourceDependencyImpact[]>;
};

/** Labels the explicit organizational access policy. */
export function resourceScopeLabel(ids: OrganizationIds) {
  return ids === null ? "全部组织" : ids.length ? `指定 ${ids.length} 个组织` : "未授权";
}

/** Displays exact version references and the organizations affected by a proposed change. */
export function DependencyImpactList({ api, impacts }: { api: ResourcePageProps["api"]; impacts: ResourceDependencyImpact[] }) {
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<Organization[]>("/api/organizations"),
    enabled: impacts.some((entry) => !!entry.organizationIds?.length) });
  if (!impacts.length) return null;
  const names = new Map(organizations.data?.map(({ id, name }) => [id, name]));
  return <Alert type="warning" showIcon title="影响的 Agent" description={<ul style={{ paddingInlineStart: 18, marginBlock: "8px 0" }}>
    {impacts.map(({ agentId, agentName, agentVersionId, agentVersionNumber, organizationIds, reason }) =>
      <li key={agentId + agentVersionId + reason}>
        {agentName} · {agentVersionNumber === null ? "草稿" : "v" + agentVersionNumber}
        <Typography.Text type="secondary"> · {organizationIds?.length
          ? organizationIds.map((id) => names.get(id) ?? id).join("、")
          : resourceScopeLabel(organizationIds)}</Typography.Text>
      </li>)}
  </ul>}/>;
}

function OrganizationGrantEditor<Entry extends OrganizationGrantEntry>({ api, path, entry, onClose, onSaved, checkImpact }:
  Omit<GrantProps<Entry>, "open" | "entry"> & { entry: Entry }) {
  const [mode, setMode] = useState<Mode>(entry.organizationIds === null ? "all" : entry.organizationIds.length ? "selected" : "none");
  const [ids, setIds] = useState<string[]>(entry.organizationIds ?? []);
  const [impact, setImpact] = useState<ResourceDependencyImpact[]>();
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<Organization[]>("/api/organizations") });
  const next = mode === "all" ? null : mode === "none" ? [] : ids;
  const save = useMutation({
    mutationFn: async () => {
      if (checkImpact && !impact) {
        const impacts = await checkImpact(entry, next);
        if (impacts.length) { setImpact(impacts); return; }
      }
      const updated = await api<Entry>(`${path}/${entry.id}/organizations`, "PATCH", { organizationIds: next, revision: entry.revision });
      await onSaved?.(updated);
      onClose();
    },
  });
  const options = (organizations.data ?? []).filter(({ id, active }) => active || ids.includes(id))
    .map(({ id, name, active }) => ({ value: id, label: active ? name : name + "（已停用）" }));
  const failure = save.error ?? organizations.error;
  return <Modal open title={"组织授权 · " + entry.name} onCancel={() => { if (!save.isPending) onClose(); }}
    footer={[
      <Button key="cancel" disabled={save.isPending} onClick={() => impact ? setImpact(undefined) : onClose()}>{impact ? "返回修改" : "取消"}</Button>,
      <Button key="save" type="primary" loading={save.isPending} disabled={mode === "selected" && !ids.length}
        onClick={() => save.mutate()}>{impact ? "确认保存授权" : "保存授权"}</Button>,
    ]}>
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {failure && <Alert type="error" showIcon title={failure.message}/>}
      {impact ? <DependencyImpactList api={api} impacts={impact}/> : <Form layout="vertical">
        <Form.Item label="授权范围" htmlFor="resource-grant-mode">
          <Radio.Group id="resource-grant-mode" value={mode} onChange={(event) => {
            setMode(event.target.value as Mode);
            save.reset();
          }}>
            <Space orientation="vertical">
              <Radio value="none">无</Radio>
              <Radio value="all">全部组织</Radio>
              <Radio value="selected">指定组织</Radio>
            </Space>
          </Radio.Group>
        </Form.Item>
        {mode === "selected" && <Form.Item label="组织" htmlFor="resource-grant-organizations" required>
          <Select id="resource-grant-organizations" mode="multiple" placeholder="至少选择一个组织" value={ids}
            showSearch={{ optionFilterProp: "label" }} options={options} loading={organizations.isPending}
            onChange={(value) => { setIds(value); save.reset(); }}/>
        </Form.Item>}
      </Form>}
    </Space>
  </Modal>;
}

/** Saves grants independently of resource configuration and publication changes. */
export function OrganizationGrantModal<Entry extends OrganizationGrantEntry>({ open, entry, ...props }: GrantProps<Entry>) {
  return open && entry ? <OrganizationGrantEditor key={entry.id} {...props} entry={entry}/> : null;
}
