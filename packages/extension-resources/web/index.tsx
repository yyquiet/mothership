import { requiredTextRules, translatedText, type MessageKey, useT } from "@mothership/ui/i18n";
import { useEffect, useState } from "react";
import { Alert, Button, Empty, Form, Input, Modal, Space, Spin, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FailureText, PageHeader, WorkDrawer, usePermissions, type BrowserApi } from "@mothership/ui";
import { DependencyImpactList, OrganizationGrantDrawer, OrganizationScope, PublicationSummary } from "@mothership/publications/web";
import { systemResourceKeyPattern, type ResourceImpactProposal } from "@mothership/publications/contracts";
import type { ResourceType } from "../contracts";
import { ResourceDetails } from "./detail";
import { current, path, readImpact, resourceApi, typePath, type Entry } from "./resource";

type Confirmation = {
  entry: Entry; action: MessageKey; version?: number; method: "POST" | "DELETE" | "PATCH"; target: string;
  enabled?: boolean; warning?: MessageKey; proposal?: ResourceImpactProposal;
};

function EditorDrawer({ entry, type, api, onClose, onSaved }: {
  entry?: Entry; type: ResourceType; api: BrowserApi; onClose(): void; onSaved(entry: Entry): void;
}) {
  const t = useT();
  type Fields = { name: string; key: string; values: Record<string, string> };
  const [form] = Form.useForm<Fields>();
  const initial = entry && (entry.draft ?? current(entry));
  const removed = Object.keys(initial?.definition.values ?? {}).filter(key => !Object.hasOwn(type.fields, key));
  const save = useMutation({
    mutationFn: ({ name, key, values }: Fields) => {
      const definition = { type: type.type, installationId: type.installationId, generation: type.generation, values: values ?? {} };
      return entry ? api<Entry>(path + "/" + entry.id + "/draft", "PUT", { name, revision: entry.revision, definition })
        : api<Entry>(path, "POST", { key, name, definition });
    },
    onSuccess: onSaved,
  });
  return <WorkDrawer open title={t(entry ? "extensionResources.editResource" : "extensionResources.createResource", { name: type.title })} onClose={onClose}
    onSubmit={() => form.submit()} submitting={save.isPending} submitText={t("common.saveDraft")}>
    {!!removed.length && <Alert type="warning" showIcon title={t("extensionResources.removedFields", { fields: removed.join(", ") })}/>}
    {save.error && <Alert type="error" showIcon title={<FailureText failure={save.error}/>}/>}
    <Form<Fields> layout="vertical" form={form} disabled={save.isPending} onFinish={values => save.mutate(values)}
      initialValues={{ name: initial?.name, key: entry?.key, values: initial?.definition.values }}>
      <Form.Item name="name" label={t("common.name")} rules={requiredTextRules(120)}><Input/></Form.Item>
      <Form.Item name="key" label={t("common.resourceKey")} extra={t("common.permanentAfterCreation")} rules={[{ required: true, pattern: new RegExp(systemResourceKeyPattern),
        message: translatedText("common.use164LowercaseLettersDigits") }]}><Input readOnly={!!entry}/></Form.Item>
      {Object.entries(type.fields).map(([field, label]) =>
        <Form.Item key={field} name={["values", field]} label={label} rules={requiredTextRules(8192)}>
          <Input.TextArea autoSize={{ minRows: 3, maxRows: 10 }}/>
        </Form.Item>)}
      <Typography.Text type="secondary">{entry?.currentVersionId ? t("extensionResources.savingADraftKeepsTheCurrent") : t("extensionResources.grantAccessSeparatelyAfterPublishing")}</Typography.Text>
    </Form>
  </WorkDrawer>;
}

function ConfirmAction({ api, type, request, onClose, refresh }: {
  api: BrowserApi; type: ResourceType; request: Confirmation; onClose(): void; refresh(): Promise<void>;
}) {
  const t = useT();
  const { entry, method, target, enabled, warning, proposal } = request;
  const action = t(request.action) + (request.version === undefined ? "" : " v" + request.version);
  const canRead = !!usePermissions()["agent.read"];
  const impact = useQuery({
    queryKey: [path, entry.id, "impact", entry.revision, proposal], enabled: canRead && !!proposal, staleTime: 0,
    queryFn: () => readImpact(api, entry, proposal!),
  });
  const write = useMutation({
    mutationFn: () => api(path + "/" + entry.id + target, method, { revision: entry.revision, enabled }),
    onSuccess: () => { onClose(); return refresh(); },
    onError: refresh,
  });
  return <Modal open title={action + " · " + (target === "/publish" ? entry.draft?.name : entry.name)}
    confirmLoading={write.isPending} okText={action} cancelText={t("common.cancel")} cancelButtonProps={{ disabled: write.isPending }}
    okButtonProps={{ danger: !!proposal, disabled: impact.isFetching || impact.isError }}
    onOk={() => write.mutate()} onCancel={() => { if (!write.isPending) onClose(); }}>
    <Space orientation="vertical" className="ms-full-width">
      {warning ? t(warning) : <PublicationSummary api={api} organizationIds={entry.organizationIds}
        userIds={entry.userIds} enabled={entry.enabled} checks={type.title}/>}
      {proposal && !canRead && <Typography.Text type="secondary">{t("extensionResources.agentReadAccessRequiredToList")}</Typography.Text>}
      {impact.isFetching && <Spin/>}
      {impact.error && <Alert type="error" showIcon title={<FailureText failure={impact.error}/>}
        action={<Button onClick={() => void impact.refetch()}>{t("common.retry")}</Button>}/>}
      {impact.data && <DependencyImpactList api={api} impacts={impact.data}/>}
      {write.error && <Alert type="error" showIcon title={<FailureText failure={write.error}/>}/>}
    </Space>
  </Modal>;
}

function TypePage({ api, type }: { api: BrowserApi; type: ResourceType }) {
  const t = useT();
  const client = useQueryClient();
  const permissions = usePermissions();
  const entries = useQuery({ queryKey: [path, type.type, type.installationId, type.generation], retry: false,
    queryFn: ({ signal }) => api<Entry[]>(path, "GET", undefined, signal) });
  const [search, setSearch] = useState("");
  const [view, setView] = useState<string>();
  const [editing, setEditing] = useState<true | Entry>();
  const [grant, setGrant] = useState<Entry>();
  const [confirm, setConfirm] = useState<Confirmation>();
  const rows = entries.error ? [] : entries.data ?? [];
  const selected = rows.find(row => row.id === view);
  const filter = search.trim().toLocaleLowerCase();
  const visible = rows.filter(row => [row.name, row.key, row.draft?.name].some(value => value?.toLocaleLowerCase().includes(filter)));
  const refresh = () => client.invalidateQueries({ queryKey: [path] });
  function actions(entry: Entry) {
    return <>
      {permissions["extensionResource.write"] && <Button type="link" onClick={() => setEditing(entry)}>{t("common.edit")}</Button>}
      {permissions["extensionResource.grant"] && <Button type="link" onClick={() => setGrant(entry)}>{t("common.access2")}</Button>}
      {permissions["extensionResource.enable"] && <Button type="link" danger={entry.enabled}
        onClick={() => setConfirm({ entry, target: "/enabled", method: "PATCH", enabled: !entry.enabled,
          proposal: entry.enabled ? { enabled: false } : undefined, action: entry.enabled ? "common.disable" : "common.enable",
          warning: entry.enabled ? "extensionResources.allVersionsAndDependentAgentsWill" : "extensionResources.aValidVersionAndAccessGrant" })}>
        {entry.enabled ? t("common.disable") : t("common.enable")}</Button>}
    </>;
  }
  return <section className="ms-page">
    <PageHeader title={type.title} description={t("extensionResources.workspacesUseTheCurrentReleaseAgents")}
      extra={permissions["extensionResource.write"] && <Button type="primary" disabled={!entries.isSuccess} onClick={() => setEditing(true)}>{t("extensionResources.createResource", { name: type.title })}</Button>}/>
    <div className="ms-toolbar">
      <Input aria-label={t("extensionResources.searchResource", { name: type.title })} placeholder={t("common.searchByNameOrKey")} allowClear value={search} style={{ maxWidth: 340 }}
        onChange={event => setSearch(event.target.value)}/>
      <Typography.Text type="secondary">{t("extensionResources.newResourcesStartWithNoGrants")}</Typography.Text>
    </div>
    {entries.error && <Alert type="error" showIcon title={<FailureText failure={entries.error}/>} action={<Button onClick={() => {
      void client.invalidateQueries({ queryKey: [typePath] });
      void entries.refetch();
    }}>{t("common.retry")}</Button>}/>}
    <Table<Entry> rowKey="id" loading={entries.isPending} scroll={{ x: 820 }} dataSource={visible} pagination={{ hideOnSinglePage: true }}
      locale={{ emptyText: entries.error ? t("common.couldNotLoadList") : filter ? t("extensionResources.noMatching") + type.title : t("extensionResources.no") + type.title }} columns={[
        { title: t("common.nameAndKey"), render: (_, entry) => <>
          <Button type="link" style={{ whiteSpace: "normal", overflowWrap: "anywhere", height: "auto" }}
            onClick={() => setView(entry.id)}>{entry.name}</Button>
          <div className="ms-cell-note" style={{ overflowWrap: "anywhere" }}>{entry.key}</div>
        </> },
        { title: t("common.currentVersion"), width: 100, render: (_, entry) => current(entry) ? "v" + current(entry)?.number : "—" },
        { title: t("common.access"), width: 148, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: t("common.publicationStatus"), width: 164, render: (_, entry) => <Space wrap size={4}>
          {entry.currentVersionId ? current(entry)?.withdrawnAt ? <Tag color="error">{t("common.currentVersionWithdrawn")}</Tag> : <Tag color="success">{t("common.published2")}</Tag>
            : <Tag color="warning">{t("common.pendingRelease")}</Tag>}
          {!!entry.currentVersionId && entry.draft && <Tag color="warning">{t("common.unpublishedDraftAvailable")}</Tag>}
          {!entry.enabled && <Tag>{t("common.disabled")}</Tag>}
          {current(entry)?.definition.available === false && <Tag color="error">{t("extensionResources.incompatibleProtocol")}</Tag>}
        </Space> },
        { title: t("common.actions"), fixed: "right", width: 194, render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => setView(entry.id)}>{t("common.view")}</Button>{actions(entry)}
        </Space> },
      ]}/>
    {selected && <ResourceDetails key={selected.id} api={api} entry={selected} open={!editing && !grant}
      onClose={() => setView(undefined)} actions={<>
        {permissions["extensionResource.publish"] && selected.draft && <Button type="primary"
          onClick={() => setConfirm({ entry: selected, target: "/publish", method: "POST", action: "extensionResources.publishDraft" })}>{t("extensionResources.publishDraft")}</Button>}
        {actions(selected)}
      </>} onVersion={row => setConfirm({ entry: selected, action: row.withdrawnAt ? "common.restore" : "common.withdraw", version: row.number,
        target: "/versions/" + row.id + (row.withdrawnAt ? "/restore" : ""), method: row.withdrawnAt ? "POST" : "DELETE",
        proposal: row.withdrawnAt ? undefined : { withdrawnVersionId: row.id },
        warning: row.withdrawnAt ? "extensionResources.restoredVersionsStillRequireActivationAccess" : "extensionResources.dependentAgentsWillBeSuspendedUntil" })}/>}
    {editing && <EditorDrawer type={type} entry={editing === true ? undefined : editing} api={api} onClose={() => setEditing(undefined)} onSaved={entry => {
      setEditing(undefined); setView(entry.id); void refresh();
    }}/>}
    <OrganizationGrantDrawer api={api} path={path} entry={grant} open={!!grant} onClose={() => setGrant(undefined)} onSaved={refresh}
      checkImpact={permissions["agent.read"] ? (entry, organizationIds, userIds) => readImpact(api, entry, { organizationIds, userIds }) : undefined}/>
    {confirm && <ConfirmAction api={api} type={type} request={confirm} onClose={() => setConfirm(undefined)} refresh={refresh}/>}
  </section>;
}

/** The shell supplies its authorized catalog. Standalone callers may still resolve the old collection URL. */
export function ExtensionResourcesPage({ api, type, types, onSelectType }: {
  api: BrowserApi; type?: string; types?: readonly ResourceType[]; onSelectType?(type: string): void;
}) {
  const t = useT();
  const catalog = useQuery({ queryKey: [typePath], enabled: !types,
    queryFn: ({ signal }) => api<ResourceType[]>(typePath, "GET", undefined, signal) });
  const [choice, setChoice] = useState<string>();
  const entries = types ?? catalog.data ?? [];
  const key = type ?? choice;
  const active = key ? entries.find(row => row.type === key) : entries.length === 1 ? entries[0] : undefined;
  useEffect(() => {
    if (!type && active && onSelectType) onSelectType(active.type);
  }, [type, active, onSelectType]);
  if (!types && catalog.isPending) return <Spin/>;
  if (!types && catalog.error) return <Alert type="error" showIcon title={<FailureText failure={catalog.error}/>}
    action={<Button onClick={() => void catalog.refetch()}>{t("common.retry")}</Button>}/>;
  if (!key && entries.length > 1) return <section className="ms-page">
    <PageHeader title={t("extensionResources.selectResourceType")}/>
    <Space wrap>{entries.map(row => <Button key={row.type} onClick={() => (onSelectType ?? setChoice)(row.type)}>
      {row.title} · {row.type}
    </Button>)}</Space>
  </section>;
  if (!active || active.pageKey) return <Empty description={!entries.length ? t("extensionResources.noResourceTypesAvailable") : t("extensionResources.entryUnavailable")}/>;
  return <TypePage key={active.type + ":" + active.installationId + ":" + active.generation} api={resourceApi(api, active)} type={active}/>;
}
