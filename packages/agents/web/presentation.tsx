import { useT } from "@mothership/ui/i18n";
import { Tag, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import Markdown from "react-markdown";
import { OrganizationScope, type ResourcePageProps } from "@mothership/publications/web";
import type { OrganizationIds } from "@mothership/publications/contracts";
import type { AgentDraft, AgentPins } from "../contracts";
import { dependencyKinds, dependencyLabels, uncoveredOrganizations, type AgentDependencyCatalog, type DependencyKind,
  type DependencyResource, type DependencyVersion } from "./dependencies";

/** Displays a read-only rendering without fetching embedded images. */
export function InstructionPreview({ instructions }: { instructions?: string }) {
  const t = useT();
  return <div className="ms-version agent-instructions">
    {instructions?.trim() ? <Markdown skipHtml disallowedElements={["img"]}>{instructions}</Markdown> : t("agents.noInstructionsYet")}
  </div>;
}

/** Shows the pinned dependency's organizational scope and published metadata. */
export function DependencyMeta({ api, kind, resource, version, grants }: {
  api: ResourcePageProps["api"]; kind: DependencyKind; resource: DependencyResource; version?: DependencyVersion; grants: OrganizationIds;
}) {
  const t = useT();
  const definition = version?.definition;
  const metadata = kind === "extensionResources" ? definition?.type : kind === "knowledge" ? t("agents.configurationAndContentProvidedUpstream") : !definition ? undefined : kind === "skills"
    ? t("agents.fileCount", { count: (definition.files?.length ?? 0) + (definition.format === 1 ? 0 : 1) })
    : definition.transport === "http" ? t("agents.httpToolCount", { count: definition.tools?.length ?? 0 })
      : definition.transport === "stdio" ? t("agents.stdioToolCount", { count: definition.tools?.length ?? 0 }) : undefined;
  const hasFutureGap = grants === null && resource.organizationIds !== null;
  const directory = useQuery({
    queryKey: ["organizations"], enabled: hasFutureGap,
    queryFn: () => api<{ id: string; name: string; active: boolean }[]>("/api/organizations"),
  });
  const current = directory.isError ? undefined : directory.data?.filter(({ active }) => active).map(({ id }) => id);
  const missing = uncoveredOrganizations(resource.organizationIds, grants, current);
  return <>
    <Typography.Text type="secondary" className="agent-choice-meta">
      <OrganizationScope api={api} organizationIds={resource.organizationIds} userIds={resource.userIds}/>
      {metadata && <> · {metadata}</>}
    </Typography.Text>
    {!!missing?.length && <Typography.Text type="danger" className="agent-choice-meta">
      {t("agents.missingAccess")} <OrganizationScope api={api} organizationIds={missing}/>
    </Typography.Text>}
    {missing === null && <Typography.Text type="secondary" className="agent-choice-meta">
      {directory.isError ? t("agents.cannotCheckOrganizationsWithMissingAccess") : t("agents.checkingOrganizationsWithMissingAccess")}
    </Typography.Text>}
    {hasFutureGap && <Typography.Text type="danger" className="agent-choice-meta">{t("agents.newOrganizationsAlsoNeedAccessTo")}</Typography.Text>}
  </>;
}

/** Lists the exact old and new versions considered for the selected draft dependencies. */
export function DependencyChanges({ previousPins, pins, catalog }: {
  previousPins?: AgentDraft["previousPins"]; pins: AgentPins; catalog: AgentDependencyCatalog;
}) {
  const t = useT();
  const rows = dependencyKinds.flatMap((kind) => Object.entries(pins[kind] ?? {}).flatMap(([id, versionId]) => {
    const previous = previousPins?.[kind]?.[id];
    if (!previous || previous === versionId) return [];
    const resource = catalog[kind]?.find((item) => item.id === id);
    const old = resource?.versions.find((item) => item.id === previous);
    const next = resource?.versions.find((item) => item.id === versionId);
    return [{ key: kind + id, name: resource?.name ?? dependencyLabels[kind],
      old: old ? `v${old.number}` : previous, next: next ? `v${next.number}` : versionId }];
  }));
  return rows.length ? <ul className="agent-change-list">{rows.map((row) =>
    <li key={row.key}>{row.name} <Tag>{row.old} → {row.next}</Tag></li>)}</ul> : <>{t("agents.noUpdatesAvailableForTheSelected")}</>;
}
