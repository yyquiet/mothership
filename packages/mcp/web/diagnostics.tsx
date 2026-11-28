import { WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Empty, Space, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import type { McpConnection, McpField, McpPublishedConfig, McpTestReport, McpTestStage } from "../contracts";

const phases: { key: McpTestStage; label: string }[] = [
  { key: "connection", label: "连接 / 进程启动" }, { key: "initialize", label: "MCP 初始化" }, { key: "discovery", label: "工具发现" },
];
const phaseState = { pending: { color: "default", text: "待执行" }, passed: { color: "success", text: "通过" }, failed: { color: "error", text: "失败" } };

/** Displays a handshake report without offering to execute discovered tools. */
export function TestStages({ result, running }: { result?: McpTestReport | null; running?: boolean }) {
  return <Alert type={running ? "info" : result?.state === "passed" ? "success" : result?.state === "failed" ? "error" : "info"} showIcon
    title={running || result?.state === "running" ? "正在测试配置…" : result?.state === "passed" ? "连接测试通过" : "连接测试失败"}
    description={<div className="ms-mcp-stack"><Space wrap>{phases.map(({ key, label }) => {
      const state = phaseState[result?.stages[key] ?? "pending"];
      return <Tag key={key} color={state.color}>{label} · {state.text}</Tag>;
    })}</Space>{result?.state === "failed" ? result.message : result?.state === "passed" ? `发现 ${result.tools.length} 个工具。` : "只进行握手和工具发现。"}</div>}/>;
}

/** Shows a fixed tool snapshot, with its schema in a read-only drawer. */
export function ToolList({ tools, onOpenChange }: { onOpenChange?: (open: boolean) => void; tools: Extract<McpTestReport, { state: "passed" }>["tools"] }) {
  const [selected, setSelected] = useState<string>();
  const tool = tools.find(item => item.name === selected);
  const open = !!tool;
  useEffect(() => { onOpenChange?.(open); return () => onOpenChange?.(false); }, [open, onOpenChange]);
  return <div className="ms-mcp-stack">
    <Alert type="info" showIcon title="工具来自所选修订的测试快照。上游新增工具需要重新测试并发布。"/>
    {tools.length ? tools.map(item => <div key={item.name} className="ms-mcp-tool">
      <div><Typography.Text strong>{item.name}</Typography.Text><div>{item.description}</div></div>
      <Button type="link" onClick={() => setSelected(item.name)}>详情</Button></div>)
      : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未发现工具"/>}
    <WorkDrawer size={720} open={!!tool} title={`工具详情 · ${tool?.name ?? ""}`} onClose={() => setSelected(undefined)}
      footer={<Button onClick={() => setSelected(undefined)}>关闭</Button>}>
      <p>{tool?.description}</p><Typography.Title level={5}>输入 Schema · 只读</Typography.Title>
      <pre className="ms-mcp-wrap">{JSON.stringify(tool?.inputSchema, null, 2)}</pre>
      {tool?.outputSchema && <><Typography.Title level={5}>输出 Schema</Typography.Title><pre className="ms-mcp-wrap">{JSON.stringify(tool.outputSchema, null, 2)}</pre></>}
    </WorkDrawer></div>;
}

function displayFields(fields?: McpField[], legacy?: string[]) {
  if (!fields) return legacy?.map(key => <div key={key}><code>{key}</code> <Tag>敏感值已配置</Tag></div>) ?? "—";
  return fields.length ? fields.map((field, index) => <div key={field.name + index} className="ms-mcp-wrap"><code>{field.name}</code> · {
    field.sensitive ? <Tag>{field.configured ? "敏感值已配置" : "敏感值未配置"}</Tag> : field.value}</div>) : "—";
}

/** Read-only connection summary, preserving old write-only projections. */
export function ConnectionDetails({ config }: { config: McpConnection | McpPublishedConfig }) {
  if (config.transport === "unconfigured") return <Alert type="warning" showIcon title={config.message}/>;
  const rows = config.transport === "http" ? [
    { label: "连接类型", children: "HTTP · Streamable HTTP" },
    { label: "MCP 地址", children: <code className="ms-mcp-wrap">{config.url}</code> },
    { label: "身份认证", children: config.auth === "bearer" || config.hasBearer ? `Bearer Token · ${config.hasBearer ? "已配置" : "未配置"}` : config.auth === "headers" ? "自定义请求头" : "无认证" },
    { label: "其他请求头", children: displayFields(config.headers, config.headerNames) },
    { label: "URL 参数", children: !config.query && config.hasQuery ? "敏感参数已配置" : displayFields(config.query) },
  ] : [
    { label: "连接类型", children: "stdio · 平台工具沙盒" },
    { label: "运行环境", children: config.environment === "default" ? "平台标准环境 · Node.js + Python / uv" : config.image },
    { label: "启动命令", children: <code className="ms-mcp-wrap">{config.command}</code> },
    { label: "参数", children: config.argsSensitive === false ? <code className="ms-mcp-wrap">{config.args?.join("\n") || "—"}</code> :
      config.argumentCount ? `敏感参数已配置 · ${config.argumentCount} 项` : "未配置" },
    { label: "环境变量", children: displayFields(config.env, config.envNames) },
  ];
  return <Descriptions column={1} items={[...rows, { label: "服务凭据", children: "由平台托管，成员 DSH 只获得平台代理地址和工作台凭据。" }].map(row => ({ ...row, key: row.label }))}/>;
}
