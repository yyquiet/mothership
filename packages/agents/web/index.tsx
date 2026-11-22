import { Form, Input, Select } from "antd";
import { useQuery } from "@tanstack/react-query";
import { PublicationPage, type ResourcePageProps } from "@mothership/publications/web";
import { findUnavailableDependencies, type DependencyResource } from "./dependencies";
import type { AgentDefinition } from "../src/definition";

/** Edits enterprise Agent instructions, pinned dependencies, and audience. */
export function AgentsPage({ api, organizationId, ...props }: ResourcePageProps) {
  const base = `/api/organizations/${organizationId}`;
  const query = (segment: string) => ({
    queryKey: [base + "/" + segment],
    queryFn: () => api<DependencyResource[]>(base + "/" + segment),
  });
  const models = useQuery(query("models"));
  const skills = useQuery(query("skills"));
  const mcp = useQuery(query("mcp"));
  const grants = useQuery({
    queryKey: [base + "/models/catalog"],
    queryFn: () => api<{ assigned: { alias: string; enabled: boolean }[] }>(base + "/models/catalog"),
  });
  const aliases = grants.data && new Set(grants.data.assigned.filter(({ enabled }) => enabled).map(({ alias }) => alias));
  const options = (response: DependencyResource[] | undefined, allowed?: ReadonlySet<string>) => response?.flatMap(({ name, versions }) =>
    versions.filter(({ withdrawnAt, definition }) => !withdrawnAt && (!allowed || !definition?.alias || allowed.has(definition.alias)))
      .map(({ id: value, number }) => ({ value, label: `${name} · v${number}` })));
  return <PublicationPage<AgentDefinition> {...props} api={api} organizationId={organizationId} title="定制 Agent" segment="agents"
    notice="Agent 引用具体资源版本。发布新版本不会替换已有引用；成员仍需同时获准使用所引用的模型、Skill 和 MCP。"
    versionIssues={(definition) => findUnavailableDependencies(definition, {
      models: models.data, skills: skills.data, mcp: mcp.data, grantedAliases: aliases,
    })}
    fields={<>
      <Form.Item name={["definition", "description"]} label="简介" rules={[{ required: true, max: 600 }]}><Input/></Form.Item>
      <Form.Item name={["definition", "instructions"]} label="系统指令" rules={[{ required: true, max: 32000 }]}><Input.TextArea rows={8}/></Form.Item>
      <Form.Item name={["definition", "model"]} label="默认模型版本" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" loading={models.isPending} options={options(models.data, aliases)}/>
      </Form.Item>
      <Form.Item name={["definition", "skills"]} label="Skill 版本">
        <Select mode="multiple" optionFilterProp="label" loading={skills.isPending} options={options(skills.data)}/>
      </Form.Item>
      <Form.Item name={["definition", "mcp"]} label="MCP 版本">
        <Select mode="multiple" optionFilterProp="label" loading={mcp.isPending} options={options(mcp.data)}/>
      </Form.Item>
    </>}/>;
}
