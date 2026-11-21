import { Alert, Button, Form, Select, Space, Tag } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PublicationPage, type ResourcePageProps } from "@mothership/publications/web";

function EndpointFields({ api, organizationId }: ResourcePageProps) {
  const path = `/api/organizations/${organizationId}/mcp`;
  const selected = Form.useWatch(["definition", "endpoint"]);
  const endpoints = useQuery({ queryKey: [path, "endpoints"], queryFn: () =>
    api<{ id: string; host: string; auth: "none" | "bearer" }[]>(path + "/endpoints") });
  const probe = useMutation({ mutationFn: (endpoint: string) => api<{ tools: string[] }>(path + "/probe", "POST", { endpoint }) });
  return <>
    <Form.Item name={["definition", "endpoint"]} label="平台批准的连接" rules={[{ required: true }]}>
      <Select loading={endpoints.isPending} onChange={() => probe.reset()}
        options={endpoints.data?.map(({ id, host, auth }) => ({ value: id, label: `${id} · ${host} · ${auth}` }))}/>
    </Form.Item>
    <Button disabled={!selected} loading={probe.isPending} onClick={() => probe.mutate(selected)}>测试连接</Button>
    {probe.error && <Alert type="error" title={probe.error.message}/>}
    {probe.data && <Alert type="success" title="连接通过" description={<Space wrap>{probe.data.tools.map((tool) => <Tag key={tool}>{tool}</Tag>)}</Space>}/>}
  </>;
}

/** Displays platform-managed MCP connections without disclosing service credentials. */
export function McpPage(props: ResourcePageProps) {
  return <PublicationPage {...props} title="MCP" segment="mcp"
    notice="连接和服务凭据由平台统一管理。测试通过后发布给成员；仅支持已批准的 Streamable HTTP 连接。"
    fields={<EndpointFields {...props}/>}/>;
}
