import { referenceLabel } from "./reference-label";
import { translate, useT, type MessageKey } from "@mothership/ui/i18n";
import { Alert, Button, Form, Radio, Space, Spin, Typography } from "antd";
import { FailureText, WorkDrawer, useResourceSnapshot } from "@mothership/ui";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { type OrganizationIds, type ResourceDependencyImpact } from "../contracts";
import type { ResourcePageProps } from "./index";
import { DependencyWarnings } from "./dependency-warnings";
import { grantChanges, organizationGrantLabels } from "./grant-policy";
import { GrantSubjectPicker } from "./grant-subject-picker";
import "./organization-grant.css";

/** Snapshot held while a grant change is under review. */
export type OrganizationGrantEntry = { id: string; name: string; organizationIds: OrganizationIds; userIds?: string[]; extensionIds?: string[]; revision: number };
type Organization = { id: string; name: string; active: boolean };
type GrantSubjects = { organizations: Organization[]; users: (Organization & { email: string })[] };
type Mode = "none" | "all" | "selected";

const grantResourceTypes: Partial<Record<string, MessageKey>> = {
  "/api/model-gateway/models": "publications.grantModel",
  "/api/agents": "publications.grantAgent",
  "/api/skills": "publications.grantSkill",
  "/api/mcp": "publications.grantMcp",
  "/api/plugins": "common.pluginCenter",
  "/api/knowledge": "common.knowledgeBases",
};

type GrantProps<Entry extends OrganizationGrantEntry> = {
  api: ResourcePageProps["api"];
  path: string;
  /** Hide an open draft until the resource is readable again, retaining its original revision. */
  resourceFailure?: Pick<UseQueryResult, "error" | "isFetching" | "refetch">;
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
  return ids === null ? translate("common.allOrganizations") : ids.length ? translate("publications.selectedOrganizations", { count: ids.length }) : translate("publications.noGrants");
}

/** Displays exact version references and the organizations affected by a proposed change. */
export function DependencyImpactList({ api, impacts }: { api: ResourcePageProps["api"]; impacts: ResourceDependencyImpact[] }) {
  const t = useT();
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<Organization[]>("/api/organizations"),
    enabled: impacts.some((entry) => !!entry.organizationIds?.length) });
  if (!impacts.length) return null;
  const names = organizationGrantLabels(organizations.data ?? []);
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

function OrganizationGrantEditor<Entry extends OrganizationGrantEntry>({ api, path, resourceFailure, entry: openedEntry, onClose, onSaved, checkImpact, checkDependencies, onSave, disabledReason, description, extensions }:
  Omit<GrantProps<Entry>, "open" | "entry"> & { entry: Entry }) {
  const t = useT();
  // An open authorization review must never borrow a newer revision from a query refetch.
  const [entry] = useState(openedEntry);
  const [mode, setMode] = useState<Mode>(entry.organizationIds === null ? "all" : entry.organizationIds.length ? "selected" : "none");
  const [ids, setIds] = useState<string[]>(entry.organizationIds ?? []);
  const [users, setUsers] = useState(entry.userIds ?? []);
  const [selected, setSelected] = useState(entry.extensionIds ?? []);
  const [preview, setPreview] = useState<{ impacts: ResourceDependencyImpact[]; dependencies?: { dependencyWarnings: string[] } }>();
  const reviewing = useRef(false);
  const inFlight = useRef(false);
  const review = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (preview && review.current) review.current.focus();
  }, [preview]);
  const subjects = useQuery({ queryKey: ["grant-subjects"],
    queryFn: ({ signal }) => api<GrantSubjects>("/api/grant-subjects", "GET", undefined, signal) });
  const { data: directory } = useResourceSnapshot(subjects, useQueryClient(), ["grant-subjects"]);
  const next = mode === "all" ? null : mode === "none" ? [] : ids;
  const unavailable = disabledReason?.(next, users);
  const organizations = directory?.organizations ?? [];
  const names = organizationGrantLabels(organizations);
  const accounts = new Map(directory?.users.map(({ id, name, email }) => [id, name + " · " + email]));
  const { narrowed: reduced, lostOrganizations, lostUsers, lostFuture, dirty: changedUsers,
    addedOrganizations, addedUsers, gainedFuture } = grantChanges(entry, next, users, [...names.keys()]);
  const addedExtensions = selected.filter(id => !entry.extensionIds?.includes(id));
  const extensionNames = (values: string[]) => values.map(id => extensions?.find(item => item.id === id)?.key ?? id).join(t("common.listSeparator"));
  const lostExtensions = (entry.extensionIds ?? []).filter(id => !selected.includes(id));
  const narrowed = reduced || !!lostExtensions.length;
  const dirty = changedUsers || narrowed || !!addedExtensions.length;
  const organizationNames = (values: string[]) => values.map(id => names.get(id) ?? id).join(translate("common.listSeparator"));
  const userNames = (values: string[]) => values.map(id => accounts.get(id) ?? id).join(translate("common.listSeparator"));
  const save = useMutation({
    mutationFn: async () => {
      if (unavailable) throw new Error(unavailable);
      const proposal = { organizationIds: next, userIds: users, revision: entry.revision };
      reviewing.current = false;
      if ((narrowed || checkDependencies) && !preview) {
        reviewing.current = true;
        const [impacts, dependencies] = await Promise.all([
          narrowed && checkImpact ? checkImpact(entry, next, users) : [],
          checkDependencies ? api<{ dependencyWarnings: string[] }>(`${path}/${entry.id}/grant-check`, "POST", proposal) : undefined,
        ]);
        if (narrowed || dependencies?.dependencyWarnings.length) {
          setPreview({ impacts, dependencies });
          return;
        }
      }
      reviewing.current = false;
      const updated = onSave ? await onSave(entry, next, users, selected)
        : await api<Entry>(`${path}/${entry.id}/organizations`, "PATCH", proposal);
      await onSaved?.(updated);
      onClose();
    },
    onSettled: () => { inFlight.current = false; },
  });
  const options = organizations.filter(({ id, active }) => active || ids.includes(id) || !!entry.organizationIds?.includes(id))
    .map(({ id, active }) => ({ value: id, label: names.get(id)! + (active ? "" : t("common.disabled2")) }));
  const userOptions = (directory?.users ?? []).filter(({ id, active }) => active || users.includes(id) || !!entry.userIds?.includes(id))
    .map(({ id, active }) => ({ value: id, label: accounts.get(id)! + (active ? "" : t("common.disabled2")) }));
  const extensionOptions = extensions?.map(({ id, key, active, installed }) => ({
    value: id, label: installed === false ? t("publications.previousGrant", { value: key }) : active ? key : t("publications.stopped", { value: key }),
  })) ?? [];
  const readFailure = resourceFailure ?? (subjects.error ? subjects : undefined);
  const failure = readFailure?.error ?? save.error;
  const denied = !!save.error && "status" in save.error && (save.error.status === 401 || save.error.status === 403);
  // A rejected write does not invalidate a readable directory or the original draft.
  const ready = !!directory && !resourceFailure;
  const invalid = mode === "selected" && !ids.length;
  const disabled = save.isPending;
  const canSave = dirty && ready && subjects.isSuccess && !unavailable && !invalid && !disabled;
  const changed = () => { setPreview(undefined); save.reset(); };
  const submit = () => {
    if (!canSave || inFlight.current) return;
    inFlight.current = true;
    save.mutate();
  };
  const resourceTypeLabel = grantResourceTypes[path];
  const modes = {
    none: t("publications.noOrganizationAccess"),
    all: t("publications.allActiveOrganizations"),
    selected: t("publications.selectedOrganizations2"),
  };
  const failedReview = !!save.error && reviewing.current && !denied && !("status" in save.error && save.error.status === 409);
  const originalMode = entry.organizationIds === null ? "all" : entry.organizationIds.length ? "selected" : "none";
  const footerHint = !ready ? undefined
    : !subjects.isSuccess ? t("publications.grantSubjectsRequired")
    : invalid ? t("publications.selectAtLeastOneOrganizationOr")
    : unavailable ?? (dirty ? t("publications.unsavedGrantChanges") : t("publications.noGrantChanges"));
  return <WorkDrawer open className="ms-organization-grant" title={!ready ? t("publications.grantDeniedTitle") : t("publications.manageAccess") + entry.name} onClose={onClose}
    submitting={save.isPending} dirty={dirty || invalid}
    footer={(close) => [
      footerHint && <span key="hint" className="ms-grant-dirty" role="status">{footerHint}</span>,
      <Button key="cancel" disabled={save.isPending} onClick={close}>{t("common.cancel")}</Button>,
      <Button key="save" className="ms-grant-footer-action" type="primary" loading={save.isPending} disabled={!canSave}
        onClick={submit}>{preview ? t("publications.confirmAccessChanges") : failedReview ? t("publications.retryGrantReview") : t("publications.saveAccess")}</Button>,
    ]}>
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {ready && <section className="ms-grant-current">
        {resourceTypeLabel && <div className="ms-grant-target-type">{t(resourceTypeLabel)}</div>}
        <Typography.Text strong className="ms-grant-current-heading">{t("publications.currentAccess")}</Typography.Text>
        <div className="ms-grant-current-scope">{entry.organizationIds?.length ? organizationNames(entry.organizationIds) : resourceScopeLabel(entry.organizationIds)}</div>
        <div>{t("publications.selectedUsers")} · {entry.userIds?.length ? userNames(entry.userIds) : t("common.none")}</div>
        {(extensions || !!entry.extensionIds?.length) && <div>{t("publications.selectedExtensions")} · {entry.extensionIds?.length ? extensionNames(entry.extensionIds) : t("common.none")}</div>}
      </section>}
      {subjects.isPending && <Spin description={t("publications.loadingGrantSubjects")}/>}
      {ready && subjects.isFetching && <Typography.Text type="secondary" role="status">{t("publications.loadingGrantSubjects")}</Typography.Text>}
      {ready && description}
      {ready && unavailable && <Alert type="warning" showIcon title={unavailable}/>}
      {failure && <Alert type="error" showIcon title={<FailureText failure={failure}/>}
        description={!readFailure && save.error && !denied ? failedReview ? t("publications.grantReviewFailed") : t("publications.grantsNotSavedReopenToReview") : undefined}
        action={readFailure && <Button onClick={() => void readFailure.refetch()} loading={readFailure.isFetching}>{t("common.retry")}</Button>}/>}
      {ready && <Form className="ms-grant-form" layout="vertical" disabled={disabled}>
        <Form.Item label={t("publications.organizationScope")} htmlFor="resource-grant-mode">
          <Radio.Group id="resource-grant-mode" aria-label={t("publications.organizationScope")} value={mode} onChange={(event) => {
            setMode(event.target.value as Mode);
            changed();
          }}>
            <Space wrap className="ms-grant-mode-options">
              <Radio value="none">{modes.none}</Radio>
              <Radio value="all">{modes.all}</Radio>
              <Radio value="selected">{modes.selected}</Radio>
            </Space>
          </Radio.Group>
          {mode === "none" && <div className="ms-grant-mode-help">{t("publications.noOrganizationAccessHelp")}</div>}
        </Form.Item>
        {mode === "selected" && <Form.Item label={t("common.organization")} htmlFor="resource-grant-organizations" required>
          <GrantSubjectPicker id="resource-grant-organizations" label={t("common.organization")} disabled={disabled}
            value={ids} options={options} previous={entry.organizationIds} placeholder={t("publications.searchOrganizations")}
            onChange={value => { setIds(value); changed(); }}/>
          {invalid && <Typography.Text type="warning">{t("publications.selectAtLeastOneOrganizationOr")}</Typography.Text>}
        </Form.Item>}
        {mode === "all" && <Typography.Paragraph type="secondary">{t("publications.includesOrganizationsAddedOrReactivatedLater")}</Typography.Paragraph>}
        <Form.Item label={t("publications.selectedUsers")} htmlFor="resource-grant-users" extra={t("publications.personalGrantsApplyIndependentlyAcrossAll")}>
          <GrantSubjectPicker id="resource-grant-users" label={t("publications.selectedUsers")} disabled={disabled} value={users}
            previous={entry.userIds ?? []} options={userOptions} placeholder={t("common.searchNameOrEmail")} onChange={value => { setUsers(value); changed(); }}/>
        </Form.Item>
        {extensions && <Form.Item label={t("publications.selectedExtensions")} htmlFor="resource-grant-extensions" extra={t("publications.onlyExtensionsDeclaringModelAccessAppear")}>
          <GrantSubjectPicker id="resource-grant-extensions" label={t("publications.selectedExtensions")} disabled={disabled}
            value={selected} previous={entry.extensionIds ?? []} options={extensionOptions} placeholder={t("publications.searchExtensions")}
            emptyText={t("publications.noEligibleExtensions")} onChange={value => { setSelected(value); changed(); }}/>
        </Form.Item>}
        {mode === "none" && !users.length && !selected.length && <Alert type="info" showIcon title={extensions ? t("publications.noOrganizationUserOrExtensionGrants") : t("publications.noOrganizationOrUserGrants")}/>}
      </Form>}
      {dirty && ready && <Alert className="ms-grant-changes" type={narrowed ? "warning" : "info"} showIcon
        title={t("publications.proposedChanges")} description={<div style={{ overflowWrap: "anywhere" }}>
          {originalMode !== mode && <div>{t("publications.grantModeTransition", { before: modes[originalMode], after: modes[mode] })}</div>}
          {!!addedOrganizations.length && <div>{t("publications.addOrganizations", { names: organizationNames(addedOrganizations) })}</div>}
          {!!addedUsers.length && <div>{t("publications.addUsers", { names: userNames(addedUsers) })}</div>}
          {!!addedExtensions.length && <div>{t("publications.addExtensions", { names: extensionNames(addedExtensions) })}</div>}
          {gainedFuture && <div>{t("publications.includesOrganizationsAddedOrReactivatedLater")}</div>}
          {!!lostExtensions.length && <div>{t("publications.revokeExtensionGrants")} {extensionNames(lostExtensions)}</div>}
          {!!lostOrganizations.length && <div>{t("publications.revokeOrganizationGrants")} {organizationNames(lostOrganizations)}</div>}
          {!!lostUsers.length && <div>{t("publications.revokePersonalGrants")} {userNames(lostUsers)}</div>}
          {lostFuture && <div>{t("publications.newOrganizationsWillNoLongerReceive2")}</div>}
        </div>}/>}
      {ready && preview && <div className="ms-grant-review" ref={review} tabIndex={-1}>
        {narrowed && <Alert type="warning" showIcon title={t("publications.confirmReducedAccess")} description={<div style={{ overflowWrap: "anywhere" }}>
          {next === null ? <div>{t("publications.allActiveOrganizationsRetainMemberAccess")}</div>
            : !!next.length && <div>{t("publications.membersRetainOrganizationAccessIn")} {organizationNames(next)}</div>}
          {!!users.length && <div>{t("publications.theseUsersRetainCrossOrganizationAccess")} {userNames(users)}</div>}
          <div>{t("publications.membersWithoutOtherGrantsLoseAccess")}</div>
        </div>}/>}
        <DependencyWarnings warnings={preview.dependencies?.dependencyWarnings}/>
        <DependencyImpactList api={api} impacts={preview.impacts}/>
        <Button disabled={save.isPending} onClick={changed}>{t("publications.reviseProposal")}</Button>
      </div>}
      {ready && <Typography.Text type="secondary">{t("publications.onlyGrantsChangeVersioningPublishingAnd")}</Typography.Text>}
    </Space>
  </WorkDrawer>;
}

/** Saves grants independently of resource configuration and publication changes. */
export function OrganizationGrantDrawer<Entry extends OrganizationGrantEntry>({ open, entry, ...props }: GrantProps<Entry>) {
  return open && entry ? <OrganizationGrantEditor key={entry.id} {...props} entry={entry}/> : null;
}
