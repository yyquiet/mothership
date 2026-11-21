import { Form, Input, Select } from "antd";
import { useQuery } from "@tanstack/react-query";
import { PublicationPage, type ResourcePageProps } from "@mothership/publications/web";

function Dependencies({ api, organizationId }: ResourcePageProps) {
  const base = `/api/organizations/${organizationId}`;
  const query = (segment: string) => ({
    queryKey: [base + "/" + segment],
    queryFn: () => api<{ name: string; versions: { id: string; number: number; withdrawnAt: string | null }[] }[]>(base + "/" + segment),
  });
  const models = useQuery(query("models"));
  const skills = useQuery(query("skills"));
  const mcp = useQuery(query("mcp"));
  const options = (response: typeof models.data) => response?.flatMap(({ name, versions }) =>
    versions.filter((item) => !item.withdrawnAt).map(({ id: value, number }) => ({ value, label: `${name} · v${number}` })));
  return <>
    <Form.Item name={["definition", "model"]} label="默认模型版本" rules={[{ required: true }]}>
      <Select showSearch optionFilterProp="label" loading={models.isPending} options={options(models.data)}/>
    </Form.Item>
    <Form.Item name={["definition", "skills"]} label="Skill 版本">
      <Select mode="multiple" optionFilterProp="label" loading={skills.isPending} options={options(skills.data)}/>
    </Form.Item>
    <Form.Item name={["definition", "mcp"]} label="MCP 版本">
      <Select mode="multiple" optionFilterProp="label" loading={mcp.isPending} options={options(mcp.data)}/>
    </Form.Item>
  </>;
}

/** Edits enterprise Agent instructions, pinned dependencies, and audience. */
export function AgentsPage(props: ResourcePageProps) {
  return <PublicationPage {...props} title="定制 Agent" segment="agents"
    notice="发布 Agent 不授予其依赖权限。成员只有同时获准使用所选模型、Skill 和 MCP 版本，才会在工作台看到该 Agent。"
    fields={<>
      <Form.Item name={["definition", "description"]} label="简介" rules={[{ required: true, max: 600 }]}><Input/></Form.Item>
      <Form.Item name={["definition", "instructions"]} label="系统指令" rules={[{ required: true, max: 32000 }]}><Input.TextArea rows={8}/></Form.Item>
      <Dependencies {...props}/>
    </>}/>;
}
