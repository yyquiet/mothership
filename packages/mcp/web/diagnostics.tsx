import { translate, useT } from "@mothership/ui/i18n";
import type { TestReport } from "./test-receipts";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Empty, Space, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import type { McpConnection, McpField, McpPublishedConfig, McpTestReport, McpTestStage } from "../contracts";

const phases: { key: McpTestStage; label: string }[] = [
  { key: "connection", get label() { return translate("mcp.connectStartProcess"); } }, { key: "initialize", get label() { return translate("mcp.initializeMcp"); } }, { key: "discovery", get label() { return translate("mcp.discoverTools"); } },
];
const phaseState = { pending: { color: "default", get text() { return translate("mcp.waiting"); } }, passed: { color: "success", get text() { return translate("common.passed"); } }, failed: { color: "error", get text() { return translate("common.failed"); } } };

/** Displays a handshake report without offering to execute discovered tools. */
export function TestStages({ result, running }: { result?: TestReport | null; running?: boolean }) {
  const t = useT();
  // While the next POST is pending, the last terminal report still belongs to the previous attempt.
  if (running && result?.state !== "running") result = undefined;
  return <Alert type={running ? "info" : result?.state === "passed" ? "success" : result?.state === "failed" ? "error" : "info"} showIcon
    title={running || result?.state === "running" ? t("mcp.testingConfiguration") : result?.state === "passed" ? t("mcp.connectionTestPassed") : t("mcp.connectionTestFailed")}
    description={<div className="ms-mcp-stack"><Space wrap>{phases.map(({ key, label }) => {
      const state = phaseState[result?.stages[key] ?? "pending"];
      return <Tag key={key} color={state.color}>{label} · {state.text}</Tag>;
    })}</Space>{result?.state === "failed" ? <div className="ms-mcp-wrap"><FailureText failure={result}/></div> : result?.state === "passed" ? t("mcp.foundTools", { count: result.tools.length }) : t("mcp.checksHandshakeAndToolDiscoveryOnly")}
    {result?.attemptId && <Typography.Text type="secondary" className="ms-mcp-wrap">{t("mcp.attemptId")} <code>{result.attemptId}</code></Typography.Text>}</div>}/>;
}

/** Shows a fixed tool snapshot, with its schema in a read-only drawer. */
export function ToolList({ tools, onOpenChange }: { onOpenChange?: (open: boolean) => void; tools: Extract<McpTestReport, { state: "passed" }>["tools"] }) {
  const t = useT();
  const [selected, setSelected] = useState<string>();
  const tool = tools.find(item => item.name === selected);
  const open = !!tool;
  useEffect(() => { onOpenChange?.(open); return () => onOpenChange?.(false); }, [open, onOpenChange]);
  return <div className="ms-mcp-stack">
    <Alert type="info" showIcon title={t("mcp.toolsReflectTheTestSnapshotFor")}/>
    {tools.length ? tools.map(item => <div key={item.name} className="ms-mcp-tool">
      <div><Typography.Text strong>{item.name}</Typography.Text><div>{item.description}</div></div>
      <Button type="link" onClick={() => setSelected(item.name)}>{t("common.details")}</Button></div>)
      : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("mcp.noToolsDiscovered")}/>}
    <WorkDrawer size={720} open={!!tool} title={t("mcp.toolDetails", { value: tool?.name ?? "" })} onClose={() => setSelected(undefined)}
      footer={<Button onClick={() => setSelected(undefined)}>{t("common.close")}</Button>}>
      <p>{tool?.description}</p><Typography.Title level={5}>{t("mcp.inputSchemaReadOnly")}</Typography.Title>
      <pre className="ms-mcp-wrap">{JSON.stringify(tool?.inputSchema, null, 2)}</pre>
      {tool?.outputSchema && <><Typography.Title level={5}>{t("mcp.outputSchema")}</Typography.Title><pre className="ms-mcp-wrap">{JSON.stringify(tool.outputSchema, null, 2)}</pre></>}
    </WorkDrawer></div>;
}

function displayFields(fields?: McpField[], legacy?: string[]) {
  if (!fields) return legacy?.map(key => <div key={key}><code>{key}</code> <Tag>{translate("mcp.secretConfigured")}</Tag></div>) ?? "—";
  return fields.length ? fields.map((field, index) => <div key={field.name + index} className="ms-mcp-wrap"><code>{field.name}</code> · {
    field.sensitive ? <Tag>{field.configured ? translate("mcp.secretConfigured") : translate("mcp.secretMissing")}</Tag> : field.value}</div>) : "—";
}

/** Read-only connection summary, preserving old write-only projections. */
export function ConnectionDetails({ config }: { config: McpConnection | McpPublishedConfig }) {
  const t = useT();
  if (config.transport === "unconfigured") return <Alert type="warning" showIcon title={<FailureText failure={config}/>}/>;
  const rows = config.transport === "http" ? [
    { label: t("mcp.connectionType"), children: "HTTP · Streamable HTTP" },
    { label: t("mcp.mcpUrl"), children: <code className="ms-mcp-wrap">{config.url}</code> },
    { label: t("mcp.authentication"), children: config.auth === "bearer" || config.hasBearer ? `Bearer Token · ${config.hasBearer ? t("mcp.configured") : t("common.notConfigured")}` : config.auth === "headers" ? t("mcp.customHeaders") : t("mcp.none") },
    { label: t("mcp.otherHeaders"), children: displayFields(config.headers, config.headerNames) },
    { label: t("mcp.urlParameters"), children: !config.query && config.hasQuery ? t("mcp.secretArgumentsConfigured") : displayFields(config.query) },
  ] : [
    { label: t("mcp.connectionType"), children: t("mcp.stdioPlatformToolSandbox") },
    { label: t("mcp.runtime"), children: config.environment === "default" ? t("mcp.standardEnvironmentNodeJsPythonUv") : config.image },
    { label: t("common.startCommand"), children: <code className="ms-mcp-wrap">{config.command}</code> },
    { label: t("mcp.arguments"), children: config.argsSensitive === false ? <code className="ms-mcp-wrap">{config.args?.join("\n") || "—"}</code> :
      config.argumentCount ? t("mcp.secretArgumentsConfiguredItems", { argumentCount: config.argumentCount }) : t("common.notConfigured") },
    { label: t("mcp.environmentVariables"), children: displayFields(config.env, config.envNames) },
  ];
  return <Descriptions column={1} items={[...rows, { label: t("mcp.serviceCredentials"), children: t("mcp.managedByThePlatformMemberDsh") }].map(row => ({ ...row, key: row.label }))}/>;
}
