import { referenceLabel } from "./reference-label";
import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Select, Form, Radio, Space, Typography } from "antd";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { type OrganizationIds, type ResourceDependencyImpact } from "../contracts";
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
  return ids === null ? translate("common.allOrganizations") : ids.length ? translate("publications.selectedOrganizations", { value: ids.length }) : translate("publications.noGrants");
}

/** Displays exact version references and the organizations affected by a proposed change. */
export function DependencyImpactList({ api, impacts }: { api: ResourcePageProps["api"]; impacts: ResourceDependencyImpact[] }) {
  const t = useT();
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<Organization[]>("/api/organizations"),
    enabled: impacts.some((entry) => !!entry.organizationIds?.length) });
  if (!impacts.length) return null;
  const names = new Map(organizations.data?.map(({ id, name }) => [id, name]));
  return <Alert type="warning" showIcon title={t("publications.affectedReferences")} description={<ul style={{ paddingInlineStart: 18, marginBlock: "8px 0" }}>
    {impacts.map(reference => {
      const { organizationIds, reason, futureOrganizations } = reference;
      const { key, label } = referenceLabel(reference);
      return <li key={key + reason}>
        {label}
        <Typography.Text type="secondary"> · {organizationIds?.length
          ? organizationIds.map((id) => names.get(id) ?? id).join(translate("common.listSeparator"))
          : futureOrganizations ? t("publications.existingOrganizationGrantsArePreserved") : reference.userIds?.length && organizationIds !== null ? t("publications.personalAccessAffected") : resourceScopeLabel(organizationIds)}
          {!!reference.userIds?.length && t("publications.affectedUserIds", { value: reference.userIds.join(translate("common.listSeparator")) })}
          {futureOrganizations && t("publications.newOrganizationsWillNoLongerReceive")}</Typography.Text>
      </li>;
    })}
  </ul>}/>;
}

function OrganizationGrantEditor<Entry extends OrganizationGrantEntry>({ api, path, entry: openedEntry, onClose, onSaved, checkImpact, checkDependencies, onSave, disabledReason, description, extensions }:
  Omit<GrantProps<Entry>, "open" | "entry"> & { entry: Entry }) {
  const t = useT();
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
  const organizationNames = (values: string[]) => values.map(id => names.get(id) ?? id).join(translate("common.listSeparator"));
  const userNames = (values: string[]) => values.map(id => accounts.get(id) ?? id).join(translate("common.listSeparator"));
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
    .map(({ id, name, active }) => ({ value: id, label: active ? name : name + t("common.disabled2") }));
  const userOptions = subjects.data?.users.filter(({ id, active }) => active || users.includes(id))
    .map(({ id, active }) => ({ value: id, label: accounts.get(id)! + (active ? "" : t("common.disabled2")) }));
  const failure = save.error ?? subjects.error;
  const changed = () => { setPreview(undefined); save.reset(); };
  return <WorkDrawer open title={t("publications.access") + entry.name} onClose={onClose} submitting={save.isPending} dirty={dirty || mode === "selected" && !ids.length}
    footer={(close) => [
      <Button key="cancel" disabled={save.isPending} onClick={close}>{t("common.cancel")}</Button>,
      <Button key="save" type="primary" loading={save.isPending} disabled={!dirty || !!unavailable || !subjects.isSuccess || mode === "selected" && !ids.length}
        onClick={() => save.mutate()}>{preview ? t("publications.confirmAccessChanges") : t("publications.saveAccess")}</Button>,
    ]}>
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {description}
      {unavailable && <Alert type="warning" showIcon title={unavailable}/>}
      {failure && <Alert type="error" showIcon title={<FailureText failure={failure}/>}
        description={save.error ? t("publications.grantsNotSavedReopenToReview") : undefined} action={subjects.error && <Button onClick={() => void subjects.refetch()}>{t("common.retry")}</Button>}/>}
      <Form layout="vertical" disabled={save.isPending}>
        <Form.Item label={t("publications.organizationScope")} htmlFor="resource-grant-mode">
          <Radio.Group id="resource-grant-mode" value={mode} onChange={(event) => {
            setMode(event.target.value as Mode);
            changed();
          }}>
            <Space wrap>
              <Radio value="none">{t("publications.noneDefault")}</Radio>
              <Radio value="all">{t("publications.allActiveOrganizations")}</Radio>
              <Radio value="selected">{t("publications.selectedOrganizations2")}</Radio>
            </Space>
          </Radio.Group>
        </Form.Item>
        {mode === "selected" && <Form.Item label={t("common.organization")} htmlFor="resource-grant-organizations" required>
          <Select id="resource-grant-organizations" mode="multiple" showSearch={{ optionFilterProp: "label" }} value={ids} options={options}
            loading={subjects.isPending} placeholder={t("publications.searchOrganizations")} onChange={value => { setIds(value); changed(); }}/>
          {!ids.length && <Typography.Text type="warning">{t("publications.selectAtLeastOneOrganizationOr")}</Typography.Text>}
        </Form.Item>}
        {mode === "all" && <Typography.Paragraph type="secondary">{t("publications.includesOrganizationsAddedOrReactivatedLater")}</Typography.Paragraph>}
        <Form.Item label={t("publications.selectedUsers")} htmlFor="resource-grant-users" extra={t("publications.personalGrantsApplyIndependentlyAcrossAll")}>
          <Select id="resource-grant-users" mode="multiple" showSearch={{ optionFilterProp: "label" }} value={users} options={userOptions}
            loading={subjects.isPending} placeholder={t("common.searchNameOrEmail")} onChange={value => { setUsers(value); changed(); }}/>
        </Form.Item>
        {extensions && <Form.Item label={t("publications.selectedExtensions")} htmlFor="resource-grant-extensions" extra={t("publications.onlyExtensionsDeclaringModelAccessAppear")}>
          <Select id="resource-grant-extensions" mode="multiple" showSearch={{ optionFilterProp: "label" }} value={selected}
            options={extensions.map(({ id, key, active, installed }) => ({
              value: id,
              label: installed === false ? t("publications.previousGrant", { value: key }) : active ? key : t("publications.stopped", { value: key }),
            }))}
            placeholder={t("publications.selectConsoleExtension")} notFoundContent={t("publications.noEligibleExtensions")} onChange={value => { setSelected(value); changed(); }}/>
        </Form.Item>}
        {mode === "none" && !users.length && !selected.length && <Alert type="info" showIcon title={extensions ? t("publications.noOrganizationUserOrExtensionGrants") : t("publications.noOrganizationOrUserGrants")}/>}
      </Form>
      {preview && <>
        {narrowed && <Alert type="warning" showIcon title={t("publications.confirmReducedAccess")} description={<div style={{ overflowWrap: "anywhere" }}>
          {!!lostExtensions.length && <div>{t("publications.revokeExtensionGrants")} {lostExtensions.map(id => extensions?.find(item => item.id === id)?.key ?? id).join(translate("common.listSeparator"))}</div>}
          {!!lostOrganizations.length && <div>{t("publications.revokeOrganizationGrants")} {organizationNames(lostOrganizations)}</div>}
          {!!lostUsers.length && <div>{t("publications.revokePersonalGrants")} {userNames(lostUsers)}</div>}
          {lostFuture && <div>{t("publications.newOrganizationsWillNoLongerReceive2")}</div>}
          {next === null ? <div>{t("publications.allActiveOrganizationsRetainMemberAccess")}</div>
            : !!next.length && <div>{t("publications.membersRetainOrganizationAccessIn")} {organizationNames(next)}</div>}
          {!!users.length && <div>{t("publications.theseUsersRetainCrossOrganizationAccess")} {userNames(users)}</div>}
          <div>{t("publications.membersWithoutOtherGrantsLoseAccess")}</div>
        </div>}/>}
        <DependencyWarnings warnings={preview.warnings}/>
        <DependencyImpactList api={api} impacts={preview.impacts}/>
      </>}
      <Typography.Text type="secondary">{t("publications.onlyGrantsChangeVersioningPublishingAnd")}</Typography.Text>
    </Space>
  </WorkDrawer>;
}

/** Saves grants independently of resource configuration and publication changes. */
export function OrganizationGrantDrawer<Entry extends OrganizationGrantEntry>({ open, entry, ...props }: GrantProps<Entry>) {
  return open && entry ? <OrganizationGrantEditor key={entry.id} {...props} entry={entry}/> : null;
}
