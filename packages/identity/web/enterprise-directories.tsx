import { directorySnapshotBytes } from "../limits";
import { MessageError, currentLanguage, failureMessage, useT } from "@mothership/ui/i18n";
import { FailureText, FileButton, PageHeader, WorkDrawer, usePermissions } from "@mothership/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Input, Modal, Space, Spin, Tag, Typography } from "antd";
import { useState } from "react";
import type { IdentityApi } from "./user-management-types";

const root = "/api/enterprise-directories";
const date = (value: string | null) => value ? new Date(value).toLocaleString(currentLanguage()) : "—";
type Directory = { id: string; name: string; active: boolean; available: boolean; frozen: boolean; revision: number;
  generation: string; syncedAt: string | null; expiresAt: string | null; resources: string[] };
type Groups = Pick<Directory, "id" | "name" | "available" | "expiresAt"> & {
  items: { kind: "group" | "department"; name: string; externalId: string; organization: string; organizationId: string }[];
};
type Action = { source: Directory; operation: "snapshot" | "freeze" };

/** Reads the current membership projection only, independently for each active provider. */
export function EnterpriseGroups({ api, userId }: { api: IdentityApi; userId: string }) {
  const t = useT();
  const groups = useQuery({ queryKey: ["enterprise-directories", "user", userId], staleTime: 0, refetchInterval: 30000,
    queryFn: () => api<Groups[]>(`/api/users/${encodeURIComponent(userId)}/enterprise-groups`) });
  if (groups.error) return <Alert type="warning" title={t("identity.couldNotLoadEnterpriseDirectory")} description={<FailureText failure={groups.error}/>} action={<Button onClick={() => void groups.refetch()}>{t("common.retry")}</Button>}/>;
  if (!groups.data?.length) return null;
  return <Space orientation="vertical"><Typography.Title level={5}>{t("identity.departmentsAndGroups")}</Typography.Title>
    {groups.data.map(source => <div key={source.id}>
      <Typography.Text strong>{source.name}</Typography.Text>
      {!source.available || !source.expiresAt || Date.parse(source.expiresAt) <= Date.now() ? <Tag color="warning">{t("identity.directoryUnavailable")}</Tag>
        : source.items.length ? source.items.map(item =>
          <div key={JSON.stringify([item.organizationId, item.kind, item.externalId])}>{item.organization} · {item.kind === "group" ? t("common.group") : t("common.department")} · {item.name}</div>)
        : <div>{t("identity.noDepartmentsOrGroups")}</div>}
    </div>)}
  </Space>;
}

function DirectoryAction({ api, action: { source, operation }, onClose }: { api: IdentityApi; action: Action; onClose: () => void }) {
  const t = useT();
  const client = useQueryClient();
  const [input, setInput] = useState("");
  const [filename, setFilename] = useState("");
  const [readFailure, setReadFailure] = useState<"size" | "read">();
  const [reading, setReading] = useState(false);
  const mutation = useMutation({
    mutationFn: async () => {
      const path = `${root}/${source.id}/${operation}`, generation = source.generation;
      if (operation === "freeze") return api(path, "POST", { generation });
      let snapshot: unknown;
      try { snapshot = JSON.parse(input); } catch { throw new MessageError("identity.enterAValidJsonSnapshot"); }
      return api(path, "PUT", { generation, snapshot });
    },
    onSettled: async () => { await client.invalidateQueries({ queryKey: ["enterprise-directories"] }); },
    onSuccess: onClose,
  });
  const failure = mutation.error && <Alert showIcon type="error" title={t("identity.actionFailed")} description={<FailureText failure={mutation.error}/>}/>;
  if (operation === "freeze") return <Modal open title={t("identity.freezeDirectorySourceNow")} okText={t("identity.freeze")} cancelText={t("common.cancel")}
    okButtonProps={{ danger: true }} confirmLoading={mutation.isPending} cancelButtonProps={{ disabled: mutation.isPending }}
    onCancel={() => { if (!mutation.isPending) onClose(); }} onOk={() => { if (!mutation.isPending) mutation.mutate(); }}>
    <Typography.Paragraph>{t("identity.freezeImpact", { name: source.name, count: source.resources.length })}</Typography.Paragraph>
    {failure}
  </Modal>;
  return <WorkDrawer open title={t("identity.importDirectory", { name: source.name })} size={760} onClose={onClose}
    dirty={!!input} submitting={mutation.isPending || reading} submitText={t("identity.confirmMappingsAndImport")} submitButtonProps={{ disabled: !input.trim() }}
    onSubmit={() => mutation.mutate()}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      <Alert showIcon type="warning" title={t("identity.reviewIdMappingsACompleteSnapshot", { revision: source.revision })}
        description={t("identity.omittedRelationshipsExpireImmediatelyImportingDoes")}/>
      <Typography.Text>{t("identity.chooseAJsonFileUpTo", { maxBytes: directorySnapshotBytes / 1048576 + " MiB" })}</Typography.Text>
      <Space wrap><FileButton id="directory-file" label={t("common.chooseFile")} accept=".json,application/json" disabled={reading || mutation.isPending}
        onSelect={async ([file]) => {
          if (!file) return;
          setFilename(file.name);
          setReadFailure(undefined); setInput(""); mutation.reset();
          if (file.size > directorySnapshotBytes) { setReadFailure("size"); return; }
          setReading(true);
          try {
            setInput(await file.text());
          } catch { setReadFailure("read"); }
          finally { setReading(false); }
        }}/>
        <Typography.Text style={{ overflowWrap: "anywhere" }}>{filename}</Typography.Text>
      </Space>
      {readFailure && <Alert type="error" title={readFailure === "size"
        ? failureMessage({ code: "DIRECTORY_SNAPSHOT_SIZE_LIMIT", details: { params: { maxBytes: directorySnapshotBytes } } })
        : t("identity.checkFileSizeAndReadPermissions")}/>}
      <Input.TextArea aria-label={t("identity.fullDirectorySnapshot")} rows={16} value={input} onChange={event => { setReadFailure(undefined); setInput(event.target.value); }}
        placeholder='{"revision":1,"expiresAt":"…","users":[],"departments":[],"groups":[]}' disabled={reading || mutation.isPending}/>
      {failure}
    </Space>
  </WorkDrawer>;
}

/** Lists host-bound sources, dependent libraries and sync health, including disabled sources. */
export function EnterpriseDirectories({ api }: { api: IdentityApi }) {
  const t = useT();
  const permissions = usePermissions();
  const [action, setAction] = useState<Action>();
  const directories = useQuery({ queryKey: ["enterprise-directories"], enabled: !!permissions["extension.manage"],
    queryFn: () => api<Directory[]>(root), staleTime: 0, refetchInterval: 30000 });
  if (!permissions["extension.manage"]) return null;
  return <section className="ms-page">
    <PageHeader title={t("common.enterpriseDirectories")} description={t("console.checkSyncStatusSnapshotsAndLinked")}/>
    {directories.error ? <Alert type="error" title={t("identity.couldNotLoadEnterpriseDirectory")} description={<FailureText failure={directories.error}/>}
      action={<Button onClick={() => void directories.refetch()}>{t("common.retry")}</Button>}/> :
      directories.isPending ? <Spin/> : !directories.data?.length ? <Empty/> :
      directories.data.map(source => <Card key={source.id} size="small">
      <Space orientation="vertical" size={12} className="ms-full-width">
        <Space wrap><strong>{source.name}</strong><Tag color={source.available ? "success" : "warning"}>
          {!source.active ? t("common.disabled") : source.frozen ? t("common.frozen") : source.available ? t("common.available") : source.revision ? t("identity.snapshotExpired") : t("identity.awaitingImport")}</Tag>
          <Typography.Text type="secondary">{t("identity.revision")} {source.revision}</Typography.Text></Space>
        <Space wrap><span>{t("identity.lastSuccess")} {date(source.syncedAt)}</span><span>{t("identity.expires")} {date(source.expiresAt)}</span></Space>
        {!!source.resources.length && <details><summary>{t("identity.libraryCount", { count: source.resources.length })}</summary>
          {source.resources.map(id => <div key={id}><Typography.Text copyable>{id}</Typography.Text></div>)}</details>}
        {source.active && <Space wrap>
          <Button onClick={() => setAction({ source, operation: "snapshot" })}>{t("identity.importSnapshot")}</Button>
          <Button danger disabled={source.frozen} onClick={() => setAction({ source, operation: "freeze" })}>{t("identity.freezeNow")}</Button>
        </Space>}
      </Space>
    </Card>)}
    {!directories.error && !!directories.data?.length && action &&
      <DirectoryAction api={api} action={action} onClose={() => setAction(undefined)}/>}
  </section>;
}
