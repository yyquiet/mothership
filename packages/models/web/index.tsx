import { Button, Form, InputNumber, Select, Space, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PublicationPage, type ResourcePageProps } from "@mothership/publications/web";

/** Displays organizational model grants and manages model publications. */
export function ModelsPage(props: ResourcePageProps) {
  const { api, organizationId, platformAdmin } = props;
  const path = `/api/organizations/${organizationId}/models/catalog`;
  const query = useQuery({ queryKey: [path], queryFn: () => api<{
    configured: boolean; assigned: { id: string; alias: string; enabled: boolean }[]; choices: string[];
  }>(path) });
  const client = useQueryClient();
  const grant = useMutation({
    mutationFn: ({ alias, id }: { alias?: string; id?: string }) => id ? api(path + "/" + id, "DELETE") : api(path, "POST", { alias }),
    onSuccess: () => client.invalidateQueries({ queryKey: [path] }),
  });
  const assigned = query.data?.assigned ?? [];
  return <PublicationPage {...props} title="模型网关" segment="models" notice={!query.data?.configured
    ? "尚未连接平台网关。由部署管理员配置 LiteLLM 地址、凭据和模型目录。" : "发布新版本会保留已有 Agent 对旧版本的引用。换版时先发布新模型，再更新引用它的 Agent，最后下架旧模型。"}
    readOnly={!query.data?.configured} extra={platformAdmin && query.data?.configured && <Space wrap>
      <Select placeholder="给组织分配网关模型" value={undefined} style={{ minWidth: 220 }} loading={grant.isPending}
        options={query.data.choices.filter((alias) => !assigned.some((item) => item.alias === alias)).map((value) => ({ value }))}
        onChange={(alias) => grant.mutate({ alias })}/>
      {assigned.map(({ id, alias }) => <Tag key={id}>{alias} <Button size="small" type="link" onClick={() => grant.mutate({ id })}>撤回</Button></Tag>)}
      {grant.error?.message}
    </Space>} fields={<>
      <Form.Item name={["definition", "alias"]} label="网关模型" rules={[{ required: true }]}><Select
        options={assigned.filter(({ enabled }) => enabled).map(({ alias: value }) => ({ value }))}/></Form.Item>
      <Form.Item name={["definition", "contextWindow"]} label="上下文长度（tokens）" rules={[{ required: true }]} initialValue={128000}>
        <InputNumber min={1024} max={2_000_000}/></Form.Item>
    </>}/>;
}
