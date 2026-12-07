import { Alert, Button, Checkbox, Form, Radio, Space, Typography } from "antd";
import { WorkDrawer } from "@mothership/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { referenceLabel, type OrganizationIds, type ResourceDependencyImpact } from "../contracts";
import type { ResourcePageProps } from "./index";
import { isScopeReduction, lostOrganizationIds } from "./grant-policy";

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
  /** Optional domain guidance; the shared scope editor still owns authorization behavior. */
  description?: ReactNode;
  checkImpact?: (entry: Entry, organizationIds: OrganizationIds) => Promise<ResourceDependencyImpact[]>;
  /** Allows model grants to retain their scope-only HTTP contract. */
  onSave?: (entry: Entry, organizationIds: OrganizationIds) => Promise<Entry>;
  /** Domain availability may permit revocation while temporarily rejecting added access. */
  disabledReason?: (organizationIds: OrganizationIds) => string | undefined;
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
  return <Alert type="warning" showIcon title="受影响的引用" description={<ul style={{ paddingInlineStart: 18, marginBlock: "8px 0" }}>
    {impacts.map(reference => {
      const { organizationIds, reason, futureOrganizations } = reference;
      const { key, label } = referenceLabel(reference);
      return <li key={key + reason}>
        {label}
        <Typography.Text type="secondary"> · {organizationIds?.length
          ? organizationIds.map((id) => names.get(id) ?? id).join("、")
          : futureOrganizations ? "当前已有组织的权限保持不变" : resourceScopeLabel(organizationIds)}
          {futureOrganizations && "；以后新增组织不再自动获得依赖授权"}</Typography.Text>
      </li>;
    })}
  </ul>}/>;
}

function OrganizationGrantEditor<Entry extends OrganizationGrantEntry>({ api, path, entry: openedEntry, onClose, onSaved, checkImpact, onSave, disabledReason, description }:
  Omit<GrantProps<Entry>, "open" | "entry"> & { entry: Entry }) {
  // An open authorization review must never borrow a newer revision from a query refetch.
  const [entry] = useState(openedEntry);
  const [mode, setMode] = useState<Mode>(entry.organizationIds === null ? "all" : entry.organizationIds.length ? "selected" : "none");
  const [ids, setIds] = useState<string[]>(entry.organizationIds ?? []);
  const [impact, setImpact] = useState<ResourceDependencyImpact[]>();
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<Organization[]>("/api/organizations") });
  const next = mode === "all" ? null : mode === "none" ? [] : ids;
  const unavailable = disabledReason?.(next);
  const narrowed = isScopeReduction(entry.organizationIds, next);
  const lost = lostOrganizationIds(entry.organizationIds, next, organizations.data?.map(({ id }) => id) ?? []);
  const names = new Map(organizations.data?.map(({ id, name }) => [id, name]));
  const save = useMutation({
    mutationFn: async () => {
      if (unavailable) throw new Error(unavailable);
      if (narrowed && impact === undefined) {
        setImpact(checkImpact ? await checkImpact(entry, next) : []);
        return;
      }
      const updated = onSave ? await onSave(entry, next)
        : await api<Entry>(`${path}/${entry.id}/organizations`, "PATCH", { organizationIds: next, revision: entry.revision });
      await onSaved?.(updated);
      onClose();
    },
  });
  const options = (organizations.data ?? []).filter(({ id, active }) => active || ids.includes(id))
    .map(({ id, name, active }) => ({ value: id, label: active ? name : name + "（已停用）" }));
  const failure = save.error ?? organizations.error;
  const changed = () => { setImpact(undefined); save.reset(); };
  const dirty = mode !== (entry.organizationIds === null ? "all" : entry.organizationIds.length ? "selected" : "none")
    || mode === "selected" && JSON.stringify([...ids].sort()) !== JSON.stringify([...(entry.organizationIds ?? [])].sort());
  return <WorkDrawer open title={"组织授权 · " + entry.name} onClose={onClose} submitting={save.isPending} dirty={dirty}
    footer={(close) => [
      <Button key="cancel" disabled={save.isPending} onClick={close}>取消</Button>,
      <Button key="save" type="primary" loading={save.isPending} disabled={!!unavailable || organizations.isPending || organizations.isError || mode === "selected" && !ids.length}
        onClick={() => save.mutate()}>{impact !== undefined ? "确认调整授权" : "保存授权"}</Button>,
    ]}>
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {description}
      {unavailable && <Alert type="warning" showIcon title={unavailable}/>}
      {failure && <Alert type="error" showIcon title={failure.message}
        description={save.error ? "当前授权未保存。请关闭后重新打开，核对最新组织范围再提交。" : undefined}/>}
      <Form layout="vertical" disabled={save.isPending}>
        <Form.Item label="授权范围" htmlFor="resource-grant-mode">
          <Radio.Group id="resource-grant-mode" value={mode} onChange={(event) => {
            setMode(event.target.value as Mode);
            changed();
          }}>
            <Space wrap>
              <Radio value="none">无（默认）</Radio>
              <Radio value="all">全部组织</Radio>
              <Radio value="selected">指定组织</Radio>
            </Space>
          </Radio.Group>
        </Form.Item>
        {mode === "selected" && <Form.Item label="组织" htmlFor="resource-grant-organizations" required>
          <div id="resource-grant-organizations"><Checkbox.Group value={ids} options={options} className="ms-resource-grant-organizations"
            onChange={(value) => { setIds(value.map(String)); changed(); }}/></div>
          {!ids.length && <Typography.Text type="warning">至少选择一个组织；不授权请选择“无”。</Typography.Text>}
        </Form.Item>}
        {mode === "none" && <Alert type="info" showIcon title="不授权任何组织" description="系统管理员仍可配置、查看、测试和发布；组织与成员无法使用。"/>}
        {mode === "all" && <Typography.Paragraph type="secondary">授权全部启用组织，也包含以后新增的启用组织。</Typography.Paragraph>}
      </Form>
      {impact !== undefined && <>
        <Alert type="warning" showIcon title="确认收窄授权" description={<>
          <div>{lost.length ? lost.map((id) => names.get(id) ?? "组织信息不可用").join("、") + "将失去此资源的使用权。" : "当前已有组织的使用权不变。"}</div>
          {entry.organizationIds === null && <div>以后新增的组织将不再自动获得授权。</div>}
          <div>配置、当前发布与启用状态保持原值。</div>
        </>}/>
        {impact.length ? <DependencyImpactList api={api} impacts={impact}/> : <Typography.Text type="secondary">{checkImpact ? "暂无受影响的引用，失权组织仍将无法使用此资源。" : "失权组织与成员将无法继续使用此资源。"}</Typography.Text>}
      </>}
      <Typography.Text type="secondary">只修改组织授权，不创建内容版本，不自动发布或启用。</Typography.Text>
    </Space>
  </WorkDrawer>;
}

/** Saves grants independently of resource configuration and publication changes. */
export function OrganizationGrantDrawer<Entry extends OrganizationGrantEntry>({ open, entry, ...props }: GrantProps<Entry>) {
  return open && entry ? <OrganizationGrantEditor key={entry.id} {...props} entry={entry}/> : null;
}
