import { useT } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Empty, Space, Spin, Table, Tabs, Tag, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { FailureText, TableDateTime, usePermissions, type BrowserApi } from "@mothership/ui";
import { referenceLabel, OrganizationScope, ResourceHistory, SystemResourceDrawer } from "@mothership/publications/web";
import type { ResourceReference } from "@mothership/publications/contracts";
import type { ReactNode } from "react";
import { contentRows, current, path, type Entry, type Release } from "./resource";

function Status({ entry, version }: { entry: Entry; version: Release }) {
  const t = useT();
  return <Space wrap size={4}>
    {version.withdrawnAt ? <Tag color="error">{t("common.withdrawn")}</Tag> : entry.currentVersionId === version.id
      ? <Tag color="success">{t("common.currentRelease")}</Tag> : <Tag>{t("common.versionHistory")}</Tag>}
    {!entry.enabled && <Tag>{t("common.disabled")}</Tag>}
    {!version.definition.available && <Tag color="error">{t("extensionResources.incompatibleProtocol")}</Tag>}
  </Space>;
}

function Content({ entry }: { entry: Entry }) {
  const t = useT();
  const version = current(entry);
  const rows = contentRows(entry);
  const changes = rows.filter(row => row.published !== row.draft).length;
  return <Space orientation="vertical" size={16} className="ms-full-width">
    {entry.draft && <Alert showIcon type="info" title={!version ? t("extensionResources.draftUnpublished") :
      changes ? t("extensionResources.draftSummary", { count: changes }) : t("extensionResources.draftMatchesTheCurrentRelease")}/>}
    {rows.map(row => <div key={row.key} className="ms-version">
      <Space wrap><Typography.Text strong>{row.label}</Typography.Text>
        {version && entry.draft && row.published !== row.draft && <Tag color="warning">{t("extensionResources.modified")}</Tag>}
      </Space>
      {version && <><div className="ms-cell-note">{t("extensionResources.currentVersionV")}{version.number}</div><pre>{row.published ?? t("extensionResources.fieldAbsent")}</pre></>}
      {entry.draft && (!version || row.published !== row.draft) &&
        <><div className="ms-cell-note">{t("common.draft")}</div><pre>{row.draft ?? t("extensionResources.removed")}</pre></>}
    </div>)}
  </Space>;
}

function References({ entry, api }: { entry: Entry; api: BrowserApi }) {
  const t = useT();
  const allowed = !!usePermissions()["agent.read"];
  const references = useQuery({ queryKey: [path, entry.id, "references", entry.revision], enabled: allowed, staleTime: 0,
    queryFn: ({ signal }) => api<ResourceReference[]>(path + "/" + entry.id + "/references", "GET", undefined, signal) });
  if (!allowed) return <Alert type="info" showIcon title={t("extensionResources.agentReadAccessRequiredToView")}/>;
  if (references.isPending) return <Spin/>;
  if (references.error) return <Alert type="error" showIcon title={<FailureText failure={references.error}/>}
    action={<Button onClick={() => void references.refetch()}>{t("common.retry")}</Button>}/>;
  return <Space orientation="vertical" className="ms-full-width" size={16}>
    <Typography.Text type="secondary">{t("extensionResources.agentsPinTheSelectedVersionNew")}</Typography.Text>
    {references.data.length ? references.data.map(row => {
      const ref = referenceLabel(row);
      return <div className="ms-version" key={ref.key}>
        <Typography.Title level={5}>{ref.label}</Typography.Title>
        <OrganizationScope api={api} organizationIds={row.organizationIds} userIds={row.userIds}/>
        {entry.versions.filter(version => row.dependencyVersionIds?.includes(version.id)).map(version =>
          <div key={version.id}><Space wrap><span>{t("extensionResources.pinnedV")}{version.number}</span><Status entry={entry} version={version}/></Space></div>)}
      </div>;
    }) : <Empty description={t("extensionResources.noPinnedReferences")} image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
  </Space>;
}

/** Preserve the selected tab while editing the draft or grants in a separate drawer. */
export function ResourceDetails({ entry, api, open, actions, onClose, onVersion }: {
  entry: Entry; api: BrowserApi; open: boolean; actions: ReactNode; onClose(): void; onVersion(version: Release): void;
}) {
  const t = useT();
  const publish = usePermissions()["extensionResource.publish"];
  return <SystemResourceDrawer title={entry.name} subtitle={entry.key} open={open} onClose={onClose} actions={actions}>
    <Tabs items={[
      { key: "content", label: t("extensionResources.templateContent"), children: <Content entry={entry}/> },
      { key: "versions", label: t("common.release"), children: <Table<Release> rowKey="id" size="small" scroll={{ x: 690 }}
        locale={{ emptyText: t("common.notYetPublished") }} dataSource={entry.versions} pagination={{ hideOnSinglePage: true }}
        expandable={{ expandedRowRender: ({ definition }) => <Descriptions size="small" column={1} items={[
          { key: "tool", label: t("extensionResources.readOnlyTools"), children: definition.tool + t("extensionResources.protocol") + definition.protocol },
          { key: "description", label: t("common.purpose"), children: definition.description },
          ...Object.entries(definition.fields).map(([key, label]) => ({ key: "field." + key, label,
            children: <div className="ms-version"><pre>{definition.values[key]}</pre></div> })),
        ]}/> }} columns={[
          { title: t("common.version"), width: 70, render: (_, row) => "v" + row.number },
          { title: t("common.name"), dataIndex: "name" },
          { title: t("common.status"), render: (_, row) => <Status entry={entry} version={row}/> },
          { title: t("common.published"), width: 130, render: (_, row) => <TableDateTime value={row.publishedAt}/> },
          { title: t("common.actions"), fixed: "right", width: 92, render: (_, row) => publish &&
            <Button type="link" danger={!row.withdrawnAt} disabled={!!row.withdrawnAt && !row.definition.available}
              onClick={() => onVersion(row)}>{row.withdrawnAt ? t("common.restore") : t("common.withdraw")}</Button> },
        ]}/> },
      { key: "references", label: t("extensionResources.references"), children: <References entry={entry} api={api}/> },
      { key: "history", label: t("common.activityLog"), children: <ResourceHistory api={api} path={path} resourceId={entry.id}/> },
    ]}/>
  </SystemResourceDrawer>;
}
