import { type MessageKey, currentLanguage, translate, translatedText, useT } from "@mothership/ui/i18n";
import { readReport, submitTest, type TestReport } from "./test-receipts";
import { FailureText, usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Dropdown, Grid, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { SystemVersion } from "@mothership/publications/contracts";
import { OrganizationScope, ResourceHistory, ResourceReferenceList, SystemResourceDrawer, type ResourcePageProps } from "@mothership/publications/web";
import { TableDateTime } from "@mothership/ui";
import { mcpProcessCategories, type McpPublishedConfig, type McpTestReport } from "../contracts";
import { currentMcpVersion, type McpEntry } from "./config-fields";
import { ConnectionDetails, TestStages, ToolList } from "./diagnostics";
import { McpActionDialog, mcpLifecycleConfirmation, useMcpReferences, type McpConfirmation } from "./actions";

// Fixed runner categories only. Never render arbitrary process output.
const processLabels = new Map<string, MessageKey>([
  [mcpProcessCategories.auth, "mcp.stderrAuth"], [mcpProcessCategories.missing, "mcp.stderrMissing"], [mcpProcessCategories.timeout, "mcp.stderrTimeout"],
] as const);
const path = "/api/mcp";
type Api = ResourcePageProps["api"];
type Version = SystemVersion<McpPublishedConfig>;
type VersionRow = { id: string; version?: Version };

/** Runtime state is independent of the release pointer and of candidate test results. */
export function runtimeLabel(state?: McpTestReport["state"] | null, sessions = 0) {
  if (state === "running") return <Tag color="processing">{translate("mcp.runningDiagnostics")}</Tag>;
  if (state === "failed") return <Tag color="error">{translate("common.connectionError")}</Tag>;
  if (sessions) return <Tag color="success">{translate("mcp.running")} {sessions} {translate("mcp.sessions")}</Tag>;
  if (state === "passed") return <Tag color="success">{translate("mcp.lastConnectionSuccessful")}</Tag>;
  return <Tag>{translate("mcp.onDemandNoSessions")}</Tag>;
}

function Runtime({ version, current, report, sessions, busy, onCheck, onStop, picker }: {
  version: Version; current: boolean; report?: TestReport | null; sessions?: number; busy: boolean;
  onCheck: () => void; onStop: () => void; picker: React.ReactNode;
}) {
  const t = useT();
  const permissions = usePermissions();
  const stdio = version.definition.transport === "stdio";
  return <div className="ms-mcp-stack">
    <Alert type="info" showIcon title={t("mcp.sessionsAreIsolatedByOrganizationWorkspace")}/>
    <Space wrap>{picker}{permissions["mcp.test"] && <Button onClick={onCheck} loading={busy} disabled={version.definition.transport === "unconfigured"}>{stdio ? t("mcp.runDiagnosticsReconnect") : t("common.checkConnection")}</Button>}
      {permissions["mcp.enable"] && <Button disabled={!sessions} onClick={onStop}>{t("mcp.endSessionsForThisVersion")}</Button>}</Space>
    <div className="ms-resource-summary"><div>{t("common.publish2")}<strong>{version.withdrawnAt ? t("common.withdrawn") : current ? t("common.currentRelease") : t("common.versionHistory")} v{version.number}</strong></div>
      <div>{t("mcp.runtime2")}<strong>{runtimeLabel(busy ? "running" : report?.state, sessions)}</strong></div><div>{t("mcp.currentSessions")}<strong>{sessions ?? "—"}</strong></div></div>
    <Descriptions column={1} items={[
      { key: "check", label: t("mcp.lastCheck"), children: report ? new Date(report.updatedAt).toLocaleString(currentLanguage()) : t("mcp.unchecked") },
      { key: "scope", label: t("mcp.isolation"), children: t("mcp.diagnosticInstancesRunWithoutMountingMember") },
      { key: "retry", label: t("mcp.retryStatus"), children: t("mcp.diagnosticRetriesToolCallsAreNever", { value: report?.retries ?? 0 }) },
      ...(stdio ? [{ key: "exit", label: t("mcp.lastExitCode"), children: report?.process?.exitCode ?? t("mcp.noExitCodeYet") }] : []),
      { key: "stop", label: t("mcp.impactOfStopping"), children: t("mcp.endExistingSessionsForThisVersion") },
    ]}/>
    {report && <TestStages result={report} running={busy}/>}
    {stdio && <section><Typography.Title level={5}>{t("mcp.diagnosticsRedactedStderr")}</Typography.Title>
      <pre className="ms-mcp-wrap">{report?.process?.stderr.map(item => t(processLabels.get(item) ?? "mcp.stderrOther")).join("\n") || t("mcp.noProcessErrorsRecorded")}</pre></section>}
  </div>;
}

/** Five-tab MCP inspector. Version-specific mutations capture the selected version and resource revision. */
export function McpDetail({ api, entry, previewDraft, generation, initialTab, close, edit, grant, open = true }: { api: Api; entry: McpEntry; previewDraft: boolean; generation: number;
  initialTab?: "runtime"; open?: boolean; close: () => void; edit: () => void; grant: () => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const screens = Grid.useBreakpoint();
  const current = currentMcpVersion(entry);
  const [choice, select] = useState(previewDraft ? "draft" : undefined);
  const [tab, setTab] = useState(previewDraft ? "versions" : initialTab ?? "config");
  useEffect(() => { if (previewDraft) { select("draft"); setTab("versions"); } }, [generation, previewDraft]);
  const [toolOpen, setToolOpen] = useState(false);
  const [history, setHistory] = useState(false), [notes, setNotes] = useState(""), [action, confirm] = useState<McpConfirmation>();
  const resource = path + "/" + entry.id;
  const draft = choice === "draft" && entry.draft || (!current && entry.draft) || undefined;
  const version = draft ? undefined : entry.versions.find(item => item.id === choice) ?? current;
  const config = draft?.definition ?? version?.definition;
  const versionName = draft ? t("mcp.candidateDraft") : version ? `${current?.id === version.id ? t("common.currentRelease") : t("common.versionHistory")} v${version.number}` : t("common.unpublished");
  const candidate = useQuery({ queryKey: [path, entry.id, "candidate", entry.draft?.revision], enabled: !!entry.draft,
    queryFn: ({ queryKey, signal }) => readReport(client, queryKey, api, resource + "/test", signal), refetchInterval: q => q.state.data?.state === "running" ? 1000 : false });
  const candidateResult = entry.draft && candidate.data?.revision === entry.draft.revision ? candidate.data : null;
  const passed = candidateResult?.state === "passed", tools = version?.definition.tools ?? (draft && passed ? candidateResult.tools : []);
  const versionPath = resource + "/versions/" + version?.id;
  const credentials = useQuery({ queryKey: [path, entry.id, version?.id, "credentials", entry.currentVersionId], enabled: !!version && tab === "config",
    queryFn: () => api<{ state: string }>(versionPath + "/credentials") });
  const sessions = useQuery({ queryKey: [path, entry.id, version?.id, "sessions"], enabled: !!version && tab === "runtime",
    queryFn: () => api<{ sessions: number }>(versionPath + "/sessions"), refetchInterval: 5000 });
  const diagnostic = useQuery({ queryKey: [path, entry.id, version?.id, "diagnostic"], enabled: !!version && tab === "runtime",
    queryFn: ({ queryKey, signal }) => readReport(client, queryKey, api, versionPath + "/diagnostic", signal), refetchInterval: q => q.state.data?.state === "running" ? 1000 : false });
  const check = useMutation({ mutationFn: (id: string) => submitTest(client, [path, entry.id, id, "diagnostic"], api, resource + "/versions/" + id + "/diagnostic"),
    onSettled: (_r, _e, id) => client.invalidateQueries({ queryKey: [path, entry.id, id] }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: [path, "runtime-summary"] }); } });
  const refs = useMcpReferences(api, entry.id, undefined, tab === "access" || tab === "versions");
  const change = useMutation({ mutationFn: (a: McpConfirmation) => api(a.url, a.method, a.stop ? undefined : { revision: a.revision, ...(a.enabled !== undefined ? { enabled: a.enabled } : {}), ...(a.publish ? { notes } : {}) }),
    onSuccess: async (_, a) => {
      if (a.deleteResource || (a.remove && !entry.versions.length)) close();
      await client.invalidateQueries({ queryKey: [path] });
      if (a.publish) { select(undefined); setNotes(""); setTab("config"); }
      if (a.copy) { select("draft"); setNotes(""); setTab("versions"); }
      confirm(undefined);
    } });
  const ask = (next: Omit<McpConfirmation, "revision">) => { change.reset(); confirm({ ...next, revision: entry.revision }); };
  const checkVersion = () => {
    if (!version) { edit(); return; }
    setTab("runtime"); check.mutate(version.id);
  };
  const refView = refs.error ? <Alert type="error" title={<FailureText failure={refs.error}/>}/> :
    refs.data ? <ResourceReferenceList api={api} references={refs.data}/> : <Typography.Text>{t("common.loadingReferences")}</Typography.Text>;
  const options = [...(entry.draft ? [{ value: "draft", label: t("mcp.candidateDraft") }] : []),
    ...entry.versions.map(item => ({ value: item.id, label: `v${item.number} · ${item.withdrawnAt ? t("common.withdrawn") : item.id === current?.id ? t("common.currentRelease") : t("common.versionHistory")}` }))];
  const picker = <Select aria-label={t("mcp.selectPreviewVersion")} value={draft ? "draft" : version?.id} options={options} onChange={select} style={{ minWidth: 160 }}/>;
  const diagnosticError = diagnostic.error ?? sessions.error ?? (check.variables === version?.id ? check.error : null);
  const busy = (check.isPending && check.variables === version?.id) || diagnostic.data?.state === "running";
  const versions: VersionRow[] = [...entry.draft ? [{ id: "draft" }] : [], ...entry.versions.map(version => ({ id: version.id, version }))];
  const checks = passed ? t("mcp.revisionPassedHandshakeAndDiscoveryTools", { revision: entry.draft?.revision, value: candidateResult.tools.length }) : t("mcp.testTheCurrentCandidateInSettings");
  return <SystemResourceDrawer open={open && !history && !toolOpen} title={draft?.name ?? version?.name ?? entry.name} subtitle={(config && "description" in config && config.description) || entry.key}
    status={<Space wrap><Tag color={draft ? "warning" : version?.withdrawnAt ? "error" : "success"}>{versionName}{version?.withdrawnAt ? t("mcp.withdrawn") : ""}</Tag>
      {!entry.enabled && <Tag>{t("common.disabled")}</Tag>}</Space>}
    actions={<Space wrap>{permissions["mcp.write"] && <Button onClick={edit}>{t("common.editSettings")}</Button>}{permissions["mcp.test"] && <Button loading={busy} disabled={version?.definition.transport === "unconfigured"} onClick={checkVersion}>{t("common.checkConnection")}</Button>}
      <Dropdown trigger={["click"]} menu={{ items: [...(permissions["mcp.enable"] ? [{ key: "toggle", label: entry.enabled ? t("common.disableResource") : t("common.enableResource") }] : []), ...(permissions["mcp.write"] ? [{ key: "delete", label: t("mcp.deleteMcp2"), danger: true }] : []), { key: "history", label: t("common.activityLog") }], onClick: ({ key }) => {
        if (key === "history") setHistory(true);
        else if (key === "delete" || key === "toggle") ask(mcpLifecycleConfirmation(entry, key));
      } }}><Button>{t("common.more")}</Button></Dropdown></Space>} onClose={close}>
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "config", label: t("mcp.connectionSettings"), children: <div className="ms-mcp-stack">{picker}
        {entry.draft && <Alert type={draft ? "warning" : "info"} showIcon title={draft ? t("mcp.previewingTheCandidateLiveVersion", { value: current ? " v" + current.number : t("common.notYetPublished") }) : t("mcp.showingThePublishedConnectionAnotherCandidate")}
          action={<Button type="link" disabled={!!draft && !current} onClick={() => select(draft ? current?.id : "draft")}>{draft ? t("common.viewCurrentRelease") : t("common.viewDraft")}</Button>}/>}
        {credentials.error && <Alert type="error" title={<FailureText failure={credentials.error}/>}/>}
        {draft && candidate.error && <Alert type="error" title={<FailureText failure={candidate.error}/>}/>}
        {credentials.data?.state === "unavailable" && <Alert type="error" showIcon title={t("mcp.secretsForThisVersionAreRevoked")}/>}
        {credentials.data?.state === "replaced" && <Alert type="warning" showIcon title={t("mcp.someSecretsWereReplacedOrRemoved")}/>}
        {config && <ConnectionDetails config={config}/>}<section><Typography.Title level={5}>{t("common.lastTest")}</Typography.Title>
          {draft ? candidateResult ? <TestStages result={candidateResult}/> : <Tag color="warning">{t("mcp.candidateUntested")}</Tag> :
            version?.definition.transport === "unconfigured" ? <Tag>{t("mcp.noRecordedTestForThisVersion")}</Tag> : <Tag color="success">{t("mcp.connectionInitializationAndDiscoveryPassedAt")}</Tag>}
          <p>{t("mcp.checksCoverHandshakeAndDiscoveryOnly")}</p></section></div> },
      { key: "tools", label: t("mcp.tools", { value: tools.length }), children: <ToolList tools={tools} onOpenChange={setToolOpen}/> },
      { key: "runtime", label: t("mcp.runtimeAndDiagnostics"), children: version ? <div className="ms-mcp-stack">
        {diagnosticError && <Alert type="error" title={<FailureText failure={diagnosticError}/>}/>}
        <Runtime version={version} current={version.id === current?.id} report={diagnostic.data} sessions={sessions.data?.sessions} busy={busy}
          picker={picker} onCheck={checkVersion} onStop={() => ask({ title: translatedText("mcp.endSessionsV", { number: version.number }), stop: version.id,
            text: translatedText("mcp.endAllSessionsForVActive", { number: version.number, value: sessions.data?.sessions ?? 0 }),
            url: versionPath + "/sessions", method: "DELETE" })}/></div> :
          <div className="ms-mcp-stack">{picker}<Alert type="info" title={t("mcp.testCandidatesInSettingsPublishedRuntime")}/></div> },
      { key: "versions", label: t("common.versionsAndDrafts"), children: <div className="ms-mcp-stack">
        <Alert type="info" showIcon title={t("mcp.viewingVersionsKeepsTheLiveConnection")}/>
        <Table<VersionRow> rowKey="id" pagination={false} dataSource={versions} scroll={{ x: 850 }} columns={[
          { title: t("common.versionStatus"), width: 115, render: (_, row) => row.version ? <div>v{row.version.number}<div><Tag>{row.version.withdrawnAt ? t("common.withdrawn") : row.id === current?.id ? t("common.currentRelease") : t("common.versionHistory")}</Tag></div></div> : <Tag color="warning">{t("common.pendingDraft")}</Tag> },
          { title: t("common.summary"), width: 140, render: (_, row) => row.version ? t("mcp.toolCount", { value: row.version.definition.transport.toUpperCase(), count: row.version.definition.tools.length }) : <>{entry.draft?.definition.transport.toUpperCase()} · {passed ? t("mcp.testPassed") : t("mcp.awaitingTest")}</> },
          { title: t("common.releaseNotes"), width: 145, render: (_, row) => row.version?.notes || "—" },
          { title: t("common.referencesPublished"), width: 142, render: (_, row) => row.version ? <div>
            {refs.data && <Typography.Text type="secondary">{refs.data.filter(ref => ref.dependencyVersionIds?.includes(row.id)).length} {t("mcp.pinnedReferences")}</Typography.Text>}
            <TableDateTime value={row.version.publishedAt}/></div> : t("common.notYetPublished") },
          { title: t("common.actions"), width: screens.sm ? 220 : 116, fixed: "right", render: (_, row) => <Space wrap size={8}>
            <Button type="link" onClick={() => { select(row.id); setTab("config"); }}>{t("common.viewContent")}</Button>
            {row.version ? <>{permissions["mcp.write"] && <Button type="link" disabled={!!row.version.withdrawnAt || row.version.definition.transport === "unconfigured"} onClick={() => ask({
              title: translatedText("mcp.copyVToDraft", { number: row.version!.number }), text: translatedText("mcp.retestAfterCopyingReEnterAny"), copy: true,
              url: resource + "/versions/" + row.id + "/copy-draft", method: "POST" })}>{t("common.copyToDraft")}</Button>}
              {permissions["mcp.publish"] && <Button type="link" danger={!row.version.withdrawnAt} onClick={() => { const restored = !!row.version!.withdrawnAt;
                ask({ title: <>{translatedText(restored ? "common.restore" : "common.withdraw")} v{row.version!.number}</>, text: restored ? translatedText("mcp.restoreAvailabilityWhileKeepingTheCurrent") : translatedText("mcp.membersWillLoseAccessToThis"),
                  proposal: restored ? undefined : { withdrawnVersionId: row.id }, url: resource + "/versions/" + row.id + (restored ? "/restore" : ""), method: restored ? "POST" : "DELETE" }); }}>
                {row.version.withdrawnAt ? t("common.restoreVersion") : t("common.withdrawVersion")}</Button>}</> : <>
              {permissions["mcp.publish"] && <Button type="link" onClick={() => ask({ title: translatedText("mcp.checkAndPublishMcp"), publish: true, text: translatedText("mcp.verifyCandidateRevisionGrantsAndRelease"), url: resource + "/publish", method: "POST" })}>{t("common.checkAndPublish")}</Button>}
              {permissions["mcp.write"] && <Button type="link" danger onClick={() => ask({ title: entry.versions.length ? translatedText("common.discardDraft") : translatedText("common.deleteUnpublishedResource"), remove: true,
                deleteResource: !entry.versions.length,
                text: entry.versions.length ? translatedText("mcp.discardThisCandidateAndKeepPublished") : translatedText("mcp.permanentlyDeleteThisResourceCandidateAnd"),
                url: resource + (entry.versions.length ? "/draft" : ""), method: "DELETE" })}>
                {entry.versions.length ? t("common.discardDraft") : t("common.deleteUnpublishedResource")}</Button>}</>}</Space> },
        ]}/><Typography.Title level={5}>{t("mcp.versionReferences")}</Typography.Title>{refView}</div> },
      { key: "access", label: t("common.accessAndReferences"), children: <div className="ms-mcp-stack"><Descriptions column={1} items={[
        { key: "scope", label: t("common.access"), children: <Space wrap><OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>{permissions["mcp.grant"] && <Button type="link" onClick={grant}>{t("common.editAccess")}</Button>}</Space> },
        { key: "policy", label: t("common.defaultRules"), children: t("common.newResourcesStartWithNoGrants") },
        { key: "state", label: t("common.resourceStatus"), children: <Tag color={entry.enabled ? "success" : "default"}>{entry.enabled ? t("common.enabled") : t("common.disabled")}</Tag> },
        { key: "impact", label: t("common.revocationImpact"), children: t("mcp.reviewAffectedOrganizationsUsersAndPinned") },
      ]}/><Typography.Title level={5}>{t("common.currentReferences")}{refs.data ? " · " + refs.data.length : ""}</Typography.Title>{refView}</div> },
    ]}/>
    {action && <McpActionDialog api={api} entry={entry} action={action}
      publication={{ notes, setNotes, checks, canPublish: passed, edit: () => { confirm(undefined); edit(); } }}
      working={change.isPending} error={change.error} onConfirm={() => change.mutate(action)} onClose={() => confirm(undefined)}/>}
    <WorkDrawer open={history} title={t("common.activityLog")} onClose={() => setHistory(false)} footer={<Button onClick={() => setHistory(false)}>{t("common.close")}</Button>}>
      {history && <ResourceHistory api={api} path={path} resourceId={entry.id}/>}</WorkDrawer>
  </SystemResourceDrawer>;
}
