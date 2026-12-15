import { Alert, Button, Select, Form, Radio, Space, Typography } from "antd";
import { WorkDrawer } from "@mothership/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { referenceLabel, type OrganizationIds, type ResourceDependencyImpact } from "../contracts";
import type { ResourcePageProps } from "./index";
import { DependencyWarnings } from "./dependency-warnings";
import { grantChanges } from "./grant-policy";

/** Snapshot held while a grant change is under review. */
export type OrganizationGrantEntry = { id: string; name: string; organizationIds: OrganizationIds; userIds?: string[]; extensionIds?: string[]; revision: number };
type Organization = { id: string; name: string; active: boolean };
type GrantSubjects = { organizations: Organization[]; users: (Organization & { email: string })[] };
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
  extensions?: { id: string; key: string; active: boolean; installed?: boolean }[];
  checkDependencies?: boolean;
  checkImpact?: (entry: Entry, organizationIds: OrganizationIds, userIds: string[]) => Promise<ResourceDependencyImpact[]>;
  /** Models and knowledge libraries use their own revision or HTTP method. */
  onSave?: (entry: Entry, organizationIds: OrganizationIds, userIds: string[], extensionIds: string[]) => Promise<Entry>;
  /** Domain availability may permit revocation while temporarily rejecting added access. */
  disabledReason?: (organizationIds: OrganizationIds, userIds: string[]) => string | undefined;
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
          : futureOrganizations ? "当前已有组织的权限保持不变" : reference.userIds?.length && organizationIds !== null ? "个人授权受影响" : resourceScopeLabel(organizationIds)}
          {!!reference.userIds?.length && ` · 受影响的用户 ID：${reference.userIds.join("、")}`}
          {futureOrganizations && "；以后新增组织不再自动获得依赖授权"}</Typography.Text>
      </li>;
    })}
  </ul>}/>;
}

function OrganizationGrantEditor<Entry extends OrganizationGrantEntry>({ api, path, entry: openedEntry, onClose, onSaved, checkImpact, checkDependencies, onSave, disabledReason, description, extensions }:
  Omit<GrantProps<Entry>, "open" | "entry"> & { entry: Entry }) {
  // An open authorization review must never borrow a newer revision from a query refetch.
  const [entry] = useState(openedEntry);
  const [mode, setMode] = useState<Mode>(entry.organizationIds === null ? "all" : entry.organizationIds.length ? "selected" : "none");
  const [ids, setIds] = useState<string[]>(entry.organizationIds ?? []);
  const [users, setUsers] = useState(entry.userIds ?? []);
  const [selected, setSelected] = useState(entry.extensionIds ?? []);
  const [preview, setPreview] = useState<{ impacts: ResourceDependencyImpact[]; warnings: string[] }>();
  const subjects = useQuery({ queryKey: ["grant-subjects"],
    queryFn: ({ signal }) => api<GrantSubjects>("/api/grant-subjects", "GET", undefined, signal) });
  const next = mode === "all" ? null : mode === "none" ? [] : ids;
  const unavailable = disabledReason?.(next, users);
  const organizations = subjects.data?.organizations ?? [];
  const names = new Map(organizations.map(({ id, name }) => [id, name]));
  const accounts = new Map(subjects.data?.users.map(({ id, name, email }) => [id, name + " · " + email]));
  const { narrowed: reduced, lostOrganizations, lostUsers, lostFuture, dirty: changedUsers } = grantChanges(entry, next, users, [...names.keys()]);
  const lostExtensions = (entry.extensionIds ?? []).filter(id => !selected.includes(id));
  const narrowed = reduced || !!lostExtensions.length;
  const dirty = changedUsers || narrowed || selected.length !== (entry.extensionIds?.length ?? 0);
  const organizationNames = (values: string[]) => values.map(id => names.get(id) ?? id).join("、");
  const userNames = (values: string[]) => values.map(id => accounts.get(id) ?? id).join("、");
  const save = useMutation({
    mutationFn: async () => {
      if (unavailable) throw new Error(unavailable);
      const proposal = { organizationIds: next, userIds: users, revision: entry.revision };
      if ((narrowed || checkDependencies) && !preview) {
        const [impacts, dependencies] = await Promise.all([
          narrowed && checkImpact ? checkImpact(entry, next, users) : [],
          checkDependencies ? api<{ dependencyWarnings: string[] }>(`${path}/${entry.id}/grant-check`, "POST", proposal) : undefined,
        ]);
        if (narrowed || dependencies?.dependencyWarnings.length) {
          setPreview({ impacts, warnings: dependencies?.dependencyWarnings ?? [] });
          return;
        }
      }
      const updated = onSave ? await onSave(entry, next, users, selected)
        : await api<Entry>(`${path}/${entry.id}/organizations`, "PATCH", proposal);
      await onSaved?.(updated);
      onClose();
    },
  });
  const options = organizations.filter(({ id, active }) => active || ids.includes(id))
    .map(({ id, name, active }) => ({ value: id, label: active ? name : name + "（已停用）" }));
  const userOptions = subjects.data?.users.filter(({ id, active }) => active || users.includes(id))
    .map(({ id, active }) => ({ value: id, label: accounts.get(id)! + (active ? "" : "（已停用）") }));
  const failure = save.error ?? subjects.error;
  const changed = () => { setPreview(undefined); save.reset(); };
  return <WorkDrawer open title={"使用授权 · " + entry.name} onClose={onClose} submitting={save.isPending} dirty={dirty || mode === "selected" && !ids.length}
    footer={(close) => [
      <Button key="cancel" disabled={save.isPending} onClick={close}>取消</Button>,
      <Button key="save" type="primary" loading={save.isPending} disabled={!dirty || !!unavailable || !subjects.isSuccess || mode === "selected" && !ids.length}
        onClick={() => save.mutate()}>{preview ? "确认调整授权" : "保存授权"}</Button>,
    ]}>
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {description}
      {unavailable && <Alert type="warning" showIcon title={unavailable}/>}
      {failure && <Alert type="error" showIcon title={failure.message}
        description={save.error ? "当前授权未保存。请关闭后重新打开，核对最新授权再提交。" : undefined} action={subjects.error && <Button onClick={() => void subjects.refetch()}>重试</Button>}/>}
      <Form layout="vertical" disabled={save.isPending}>
        <Form.Item label="组织范围" htmlFor="resource-grant-mode">
          <Radio.Group id="resource-grant-mode" value={mode} onChange={(event) => {
            setMode(event.target.value as Mode);
            changed();
          }}>
            <Space wrap>
              <Radio value="none">无（默认）</Radio>
              <Radio value="all">全部启用组织</Radio>
              <Radio value="selected">指定组织</Radio>
            </Space>
          </Radio.Group>
        </Form.Item>
        {mode === "selected" && <Form.Item label="组织" htmlFor="resource-grant-organizations" required>
          <Select id="resource-grant-organizations" mode="multiple" showSearch={{ optionFilterProp: "label" }} value={ids} options={options}
            loading={subjects.isPending} placeholder="搜索组织名称" onChange={value => { setIds(value); changed(); }}/>
          {!ids.length && <Typography.Text type="warning">至少选择一个组织，不授权请选择“无”。</Typography.Text>}
        </Form.Item>}
        {mode === "all" && <Typography.Paragraph type="secondary">包括以后新增或恢复启用的组织。</Typography.Paragraph>}
        <Form.Item label="指定用户" htmlFor="resource-grant-users" extra="个人授权在用户已加入和今后加入的所有有效组织内生效，与组织授权相互独立。">
          <Select id="resource-grant-users" mode="multiple" showSearch={{ optionFilterProp: "label" }} value={users} options={userOptions}
            loading={subjects.isPending} placeholder="搜索姓名或邮箱" onChange={value => { setUsers(value); changed(); }}/>
        </Form.Item>
        {extensions && <Form.Item label="指定扩展" htmlFor="resource-grant-extensions" extra="只列出声明模型能力的控制台扩展；已存在的历史授权可保留或撤销。扩展单独计费，需另设月预算。">
          <Select id="resource-grant-extensions" mode="multiple" showSearch={{ optionFilterProp: "label" }} value={selected}
            options={extensions.map(({ id, key, active, installed }) => ({
              value: id,
              label: installed === false ? `${key}（历史授权）` : active ? key : `${key}（未运行）`,
            }))}
            placeholder="选择控制台扩展" notFoundContent="暂无可授权的扩展" onChange={value => { setSelected(value); changed(); }}/>
        </Form.Item>}
        {mode === "none" && !users.length && !selected.length && <Alert type="info" showIcon title={extensions ? "未授权任何组织、用户或扩展" : "未授权任何组织或用户"}/>}
      </Form>
      {preview && <>
        {narrowed && <Alert type="warning" showIcon title="确认收窄授权" description={<div style={{ overflowWrap: "anywhere" }}>
          {!!lostExtensions.length && <div>撤销扩展授权 · {lostExtensions.map(id => extensions?.find(item => item.id === id)?.key ?? id).join("、")}</div>}
          {!!lostOrganizations.length && <div>撤销组织授权 · {organizationNames(lostOrganizations)}</div>}
          {!!lostUsers.length && <div>撤销个人授权 · {userNames(lostUsers)}</div>}
          {lostFuture && <div>以后新增的组织将不再自动获得授权。</div>}
          {next === null ? <div>全部启用组织的成员仍可通过组织授权使用。</div>
            : !!next.length && <div>以下组织的成员仍可通过组织授权使用 · {organizationNames(next)}</div>}
          {!!users.length && <div>以下用户仍可跨组织使用 · {userNames(users)}</div>}
          <div>没有其他授权的成员将失去使用权。配置、发布与启用状态不变。</div>
        </div>}/>}
        <DependencyWarnings warnings={preview.warnings}/>
        <DependencyImpactList api={api} impacts={preview.impacts}/>
      </>}
      <Typography.Text type="secondary">只修改使用授权，不创建内容版本，不自动发布或启用。</Typography.Text>
    </Space>
  </WorkDrawer>;
}

/** Saves grants independently of resource configuration and publication changes. */
export function OrganizationGrantDrawer<Entry extends OrganizationGrantEntry>({ open, entry, ...props }: GrantProps<Entry>) {
  return open && entry ? <OrganizationGrantEditor key={entry.id} {...props} entry={entry}/> : null;
}
