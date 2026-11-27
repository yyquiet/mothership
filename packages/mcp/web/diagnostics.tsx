import { Alert, Button, Card, Collapse, Descriptions, Empty, Space, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ResourcePageProps } from "@mothership/publications/web";
import type { McpConnection, McpPublishedConfig, McpTestReport, McpTestStage } from "../contracts";

const phases: { key: McpTestStage; label: string }[] = [
  { key: "connection", label: "连接 / 启动" }, { key: "initialize", label: "初始化" }, { key: "discovery", label: "工具发现" },
];
const phaseState = { pending: { color: "default", text: "待执行" }, passed: { color: "success", text: "通过" },
  failed: { color: "error", text: "失败" } };

export function ToolList({ tools }: { tools: Extract<McpTestReport, { state: "passed" }>["tools"] }) {
  if (!tools.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有发现工具"/>;
  return <Collapse items={tools.map(tool => ({ key: tool.name,
    label: <Typography.Text strong style={{ overflowWrap: "anywhere" }}>{tool.title || tool.name}</Typography.Text>,
    children: <>
      {tool.title && tool.title !== tool.name && <Typography.Paragraph code>{tool.name}</Typography.Paragraph>}
      {tool.description && <Typography.Paragraph style={{ overflowWrap: "anywhere" }}>{tool.description}</Typography.Paragraph>}
      <Typography.Text strong>输入 Schema</Typography.Text>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
      {tool.outputSchema && <><Typography.Text strong>输出 Schema</Typography.Text>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(tool.outputSchema, null, 2)}</pre></>}
    </>,
  }))}/>;
}

export function ConnectionDetails({ config }: { config: McpConnection | McpPublishedConfig }) {
  if (config.transport === "unconfigured") return <Alert type="warning" showIcon title={config.message}/>;
  const rows = config.transport === "http" ? [
    { label: "连接方式", children: "Streamable HTTP" },
    { label: "端点", children: <span style={{ overflowWrap: "anywhere" }}>{config.url}{config.hasQuery && "（查询参数已隐藏）"}</span> },
    { label: "Bearer 令牌", children: config.hasBearer ? "已配置" : "未配置" },
    { label: "自定义请求头", children: config.headerNames.join("、") || "—" },
  ] : [
    { label: "连接方式", children: "stdio（平台工具沙盒）" },
    { label: "镜像", children: <span style={{ overflowWrap: "anywhere" }}>{config.image}</span> },
    { label: "命令", children: <span style={{ overflowWrap: "anywhere" }}>{config.command}</span> },
    { label: "参数数量", children: config.argumentCount },
    { label: "环境变量", children: config.envNames.join("、") || "—" },
  ];
  return <Descriptions size="small" column={1} items={rows.map(row => ({ ...row, key: row.label }))}/>;
}

export function useMcpReport(api: ResourcePageProps["api"], path: string, revision?: number) {
  const client = useQueryClient();
  const key = [path, "mcp-report", revision];
  const run = useMutation({ mutationFn: () => api<McpTestReport>(path, "POST", revision === undefined ? undefined : { revision }),
    onSuccess: report => client.setQueryData(key, report), onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  const current = useQuery({ queryKey: key, queryFn: () => api<McpTestReport | null>(path),
    refetchInterval: query => run.isPending || query.state.data?.state === "running" ? 1200 : false,
  });
  return { run, current };
}

/** Shows the last real handshake and discovered tool definitions for a candidate or version. */
export function McpReport({ title, label, retryLabel, query, showTools = false }: {
  title: string; label: string; retryLabel: string; query: ReturnType<typeof useMcpReport>; showTools?: boolean;
}) {
  const { run, current } = query;
  const result = current.data, failure = run.error ?? current.error;
  const busy = run.isPending || result?.state === "running";
  return <Card size="small" title={title}>
    <Space orientation="vertical" size={12} style={{ width: "100%" }}>
      <Space size={8} wrap>
        {phases.map(({ key, label: stage }) => {
          const status = phaseState[result?.stages[key] ?? "pending"];
          return <Tag key={key} color={status.color}>{stage} · {status.text}</Tag>;
        })}
      </Space>
      {failure && <Alert type="error" showIcon title={failure.message}/>}
      {result?.state === "failed" && <Alert type="error" showIcon title={result.message}/>}
      {result?.state === "passed" && <Typography.Text type="secondary">发现 {result.tools.length} 个工具</Typography.Text>}
      {showTools && result?.state === "passed" && <ToolList tools={result.tools}/>}
      <Button loading={busy} onClick={() => run.mutate()}>{result?.state === "failed" ? retryLabel : label}</Button>
    </Space>
  </Card>;
}
