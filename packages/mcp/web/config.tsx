import { Alert, Button, Form, Input, Modal, Select, Space, Switch } from "antd";
import { useMutation } from "@tanstack/react-query";
import type { SystemResourceEntry } from "@mothership/publications/contracts";
import type { ResourcePageProps } from "@mothership/publications/web";
import type { McpConfigInput, McpConnection, McpPublishedConfig } from "../contracts";

export type McpEntry = SystemResourceEntry<McpConnection, McpPublishedConfig>;
type SecretField = { key: string; value?: string; remove?: boolean };
type Fields = {
  key: string;
  name: string;
  transport: "http" | "stdio";
  url?: string;
  bearer?: string;
  dropBearer?: boolean;
  httpHeaders?: SecretField[];
  environment?: "default" | "custom";
  image?: string;
  command?: string;
  params?: string;
  stdioEnv?: SecretField[];
};

export function currentMcpVersion(entry: McpEntry) {
  return entry.versions.find(version => version.id === entry.currentVersionId);
}

function configFor(entry?: McpEntry) {
  const version = entry && currentMcpVersion(entry);
  return entry?.draft?.definition ?? (version?.definition.transport === "unconfigured" ? undefined : version?.definition);
}

function formValues(entry?: McpEntry): Partial<Fields> {
  const config = configFor(entry);
  const resource = { key: entry?.key, name: entry?.draft?.name ?? entry?.name, environment: "default" as const };
  if (config?.transport === "http") return { ...resource, transport: "http", url: config.hasQuery ? undefined : config.url,
    httpHeaders: config.headerNames.map(key => ({ key })) };
  if (config?.transport === "stdio") return { ...resource, transport: "stdio", environment: config.environment,
    image: config.environment === "custom" ? config.image : undefined, command: config.command,
    stdioEnv: config.envNames.map(key => ({ key })) };
  return { ...resource, transport: "http", environment: "default" };
}

function secrets(rows: SecretField[] | undefined) {
  if (!rows?.length) return undefined;
  return Object.fromEntries(rows.map(({ key, value, remove }) => [key.trim(), remove ? null : value ?? ""]));
}

function parseArguments(value: string) {
  const args: unknown = JSON.parse(value);
  if (!Array.isArray(args) || args.some(item => typeof item !== "string")) throw new Error("参数须为 JSON 字符串数组。");
  return args as string[];
}

function configInput(values: Fields): McpConfigInput {
  if (values.transport === "http") return { transport: "http", url: values.url?.trim() || undefined,
    bearer: values.dropBearer ? null : values.bearer, headers: secrets(values.httpHeaders) };
  return { transport: "stdio", environment: values.environment ?? "default", image: values.image?.trim(),
    command: values.command ?? "", args: values.params?.trim() ? parseArguments(values.params) : undefined, env: secrets(values.stdioEnv) };
}

function SecretFields({ field, title, previous, form }: {
  field: "httpHeaders" | "stdioEnv"; title: string; previous: string[]; form: ReturnType<typeof Form.useForm<Fields>>[0];
}) {
  const values: SecretField[] = Form.useWatch(field, form) ?? [];
  return <Form.List name={field} rules={[{ validator: async (_, entries: SecretField[] | undefined) => {
    const names = entries?.map(({ key }) => field === "httpHeaders" ? key?.trim().toLowerCase() : key?.trim()) ?? [];
    if (new Set(names).size !== names.length) throw new Error("字段名称不能重复。");
  }}]}>
    {(rows, { add, remove }, { errors }) => <Space orientation="vertical" size={8} style={{ width: "100%", marginBottom: 16 }}>
      {rows.length > 0 && <span>{title}</span>}
      {rows.map(({ key, name }) => {
        const original = previous.includes(values[name]?.key);
        const deleted = !!values[name]?.remove;
        return <Space key={key} align="start" wrap size={8}>
          <Form.Item name={[name, "key"]} rules={[{ required: true, whitespace: true, message: "请输入字段名" }]} style={{ marginBottom: 0 }}>
            <Input disabled={original} aria-label={title + "名称"} placeholder="字段名"/>
          </Form.Item>
          {!deleted && <Form.Item name={[name, "value"]} style={{ marginBottom: 0 }}>
            <Input.Password autoComplete="new-password" aria-label={title + "值"} placeholder={original ? "已配置，留空保留" : "字段值"}/>
          </Form.Item>}
          <Form.Item name={[name, "remove"]} noStyle valuePropName="checked"><input type="hidden"/></Form.Item>
          <Button type="link" danger={!deleted} onClick={() => original
            ? form.setFieldValue([field, name, "remove"], !deleted) : remove(name)}>
            {deleted ? "保留" : "移除"}
          </Button>
        </Space>;
      })}
      <Form.ErrorList errors={errors}/>
      <Button type="dashed" disabled={rows.length >= 50} onClick={() => add({ key: "" })}>添加{title}</Button>
    </Space>}
  </Form.List>;
}

/** Edits one candidate with blank write-only values preserving the stored credentials. */
export function McpEditor({ api, path, entry, onClose, onSaved }: {
  api: ResourcePageProps["api"]; path: string; entry?: McpEntry; onClose: () => void; onSaved: (entry: McpEntry) => void;
}) {
  const [form] = Form.useForm<Fields>();
  const initial = formValues(entry), prior = configFor(entry);
  const transport = Form.useWatch("transport", form) ?? initial.transport;
  const environment = Form.useWatch("environment", form) ?? initial.environment ?? "default";
  const dropBearer = Form.useWatch("dropBearer", form);
  const save = useMutation({ mutationFn: (fields: Fields) => {
    const definition = configInput(fields);
    return entry ? api<McpEntry>(path + "/" + entry.id + "/draft", "PUT", { name: fields.name, definition, revision: entry.revision })
      : api<McpEntry>(path, "POST", { key: fields.key, name: fields.name, definition });
  }, onSuccess: onSaved });
  return <Modal open title={entry ? "配置 MCP" : "新建 MCP"} destroyOnHidden
    okText="保存草稿" cancelText="取消" confirmLoading={save.isPending} onOk={() => form.submit()}
    onCancel={() => { if (!save.isPending) onClose(); }}>
    <Form form={form} layout="vertical" initialValues={initial} onFinish={value => save.mutate(value)}>
      {save.error && <Alert type="error" showIcon title={save.error.message} style={{ marginBottom: 16 }}/>}
      <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, max: 120 }]}>
        <Input placeholder="例如工单查询"/>
      </Form.Item>
      {!entry && <Form.Item name="key" label="资源标识" rules={[{ required: true, pattern: /^[a-z][a-z0-9_-]{0,63}$/,
        message: "以小写字母开头，使用小写字母、数字、连字符或下划线，最多 64 字符。" }]}>
        <Input placeholder="例如 issue-tracker"/>
      </Form.Item>}
      <Form.Item name="transport" label="连接方式" rules={[{ required: true }]}>
        <Select options={[{ value: "http", label: "Streamable HTTP" }, { value: "stdio", label: "stdio（平台工具沙盒）" }]}/>
      </Form.Item>
      {transport === "http" ? <>
        <Form.Item name="url" label="端点 URL" rules={[{ required: prior?.transport !== "http", type: "url", max: 2048 }]}>
          <Input placeholder={prior?.transport === "http" && prior.hasQuery ? "已配置完整地址，留空保留" : "https://service.example.com/mcp"}/>
        </Form.Item>
        <Form.Item name="bearer" label="Bearer 令牌">
          <Input.Password autoComplete="new-password" disabled={dropBearer}
            placeholder={prior?.transport === "http" && prior.hasBearer ? "已配置，留空保留" : "选填"}/>
        </Form.Item>
        {prior?.transport === "http" && prior.hasBearer &&
          <Form.Item name="dropBearer" label="移除已保存的令牌" valuePropName="checked"><Switch/></Form.Item>}
        <SecretFields field="httpHeaders" title="自定义请求头" form={form} previous={prior?.transport === "http" ? prior.headerNames : []}/>
      </> : <>
        <Form.Item name="environment" label="运行环境">
          <Select options={[{ value: "default", label: "内置 Node.js / Python / uv" }, { value: "custom", label: "兼容镜像" }]}/>
        </Form.Item>
        {environment === "custom" && <Form.Item name="image" label="镜像"
          extra="镜像须提供 Node.js 和 /opt/mothership/mcp-runner.mjs 入口。" rules={[{ required: prior?.transport !== "stdio" || prior.environment !== "custom" }]}>
          <Input placeholder="registry.example.com/mcp-runner:1.0"/>
        </Form.Item>}
        <Form.Item name="command" label="命令" rules={[{ required: true, whitespace: true }]}>
          <Input placeholder="例如 npx 或 uvx"/>
        </Form.Item>
        <Form.Item name="params" label="参数数组（JSON）" extra={prior?.transport === "stdio" && prior.argumentCount
          ? `已保存 ${prior.argumentCount} 项，留空保留，输入 [] 清空。` : undefined}
          rules={[{ validator: async (_, value?: string) => { if (value?.trim()) parseArguments(value); } }]}>
          <Input.TextArea rows={3} placeholder={'["-y", "your-mcp-package"]'}/>
        </Form.Item>
        <SecretFields field="stdioEnv" title="环境变量" form={form} previous={prior?.transport === "stdio" ? prior.envNames : []}/>
      </>}
    </Form>
  </Modal>;
}
