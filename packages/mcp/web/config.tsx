import { usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Checkbox, Form, Input, Modal, Radio, Select, Space, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { systemResourceKeyPattern } from "@mothership/publications/contracts";
import type { ResourcePageProps } from "@mothership/publications/web";
import { privateMcpField, type McpTestReport } from "../contracts";
import { configFor, configInput, formValues, reconcileFields, type Fields, type McpEntry, type Row, type RowKind } from "./config-fields";
import { ConnectionDetails, TestStages } from "./diagnostics";

type EditorForm = ReturnType<typeof Form.useForm<Fields>>[0];

function RowFields({ field, title, form, onChange }: { field: RowKind; title: string; form: EditorForm; onChange: () => void }) {
  const values: Row[] = Form.useWatch(field, form) ?? [];
  return <Form.List name={field} rules={[{ validator: async (_, entries: Row[] = []) => {
    const names = entries.map(row => field === "headers" ? row.name?.trim().toLowerCase() : row.name?.trim());
    if (new Set(names).size !== names.length) throw new Error("字段名称不能重复。");
  }}]}>
    {(rows, { add, remove }, { errors }) => <section className="ms-mcp-fields">
      <div className="ms-mcp-fields-heading"><Typography.Text strong>{title}</Typography.Text>
        <Button size="small" disabled={rows.length >= 50} onClick={() => add({ name: "", value: "", sensitive: false })}>添加{title}</Button></div>
      {rows.map(({ key, name }) => {
        const row = values[name], forced = privateMcpField(row?.name ?? "");
        const sensitive = forced || !!row?.sensitive;
        return <div key={key} className="ms-mcp-field-row">
          <Form.Item name={[name, "name"]} label="名称" rules={[{ required: true, whitespace: true, message: "请输入字段名" }]}>
            <Input readOnly={row?.existing} aria-label={title + "名称"} placeholder={field === "env" ? "例如 SERVICE_MODE" : field === "headers" ? "例如 X-Tenant" : "例如 tenant"}/>
          </Form.Item>
          <div><Form.Item name={[name, "value"]} label={sensitive ? "值（敏感，只写）" : "值（普通配置，可查看）"}
            rules={[{ validator: async (_, value) => { if (!row?.remove && row?.configured && !sensitive && !value) throw new Error("原私密值需要重新输入。"); } }]}>
            {sensitive ? <Input.Password disabled={row?.remove} autoComplete="new-password" aria-label={title + "值"}
              placeholder={row?.configured ? "已配置，留空保留" : "输入敏感值"}/> : <Input disabled={row?.remove} aria-label={title + "值"}/>}
          </Form.Item>
          <Form.Item name={[name, "sensitive"]} noStyle valuePropName="checked" getValueProps={value => ({ checked: forced || !!value })}>
            <Checkbox disabled={forced || row?.remove}>敏感值 · 只写不回显</Checkbox>
          </Form.Item></div>
          <Button type="link" danger={!row?.remove} onClick={() => { onChange(); if (row?.existing) form.setFieldValue([field, name], { ...row, remove: !row.remove }); else remove(name); }}>{row?.remove ? "撤销移除" : "移除"}</Button>
          <Form.Item name={[name, "existing"]} hidden><Input/></Form.Item>
          <Form.Item name={[name, "configured"]} hidden><Input/></Form.Item>
          <Form.Item name={[name, "remove"]} hidden><Input/></Form.Item>
        </div>;
      })}
      <Form.ErrorList errors={errors}/>
      <Typography.Text type="secondary">{field === "query" ? "地址中的参数会拆到这里。认证参数始终只写。" : "普通配置可查看，认证、Token 和密钥字段始终只写。"}</Typography.Text>
    </section>}
  </Form.List>;
}

/** Saves a fixed candidate before testing and keeps all edits inside the drawer. */
export function McpEditor({ api, path, entry, onClose, onSaved, onPreview }: {
  api: ResourcePageProps["api"]; path: string; entry?: McpEntry; onClose: () => void; onSaved: (entry: McpEntry) => void; onPreview: (entry: McpEntry) => void;
}) {
  const permissions = usePermissions();
  const [form] = Form.useForm<Fields>();
  const [saved, setSaved] = useState(entry), [dirty, setDirty] = useState(false), [discard, setDiscard] = useState(false);
  const [closing, setClosing] = useState(false);
  const [testing, setTesting] = useState(false), [urlError, setUrlError] = useState("");
  const [conflict, setConflict] = useState(false), [review, setReview] = useState<McpEntry>();
  const reload = useMutation({ mutationFn: () => api<McpEntry>(path + "/" + saved!.id), onSuccess: setReview });
  const prior = configFor(saved), initial = formValues(saved);
  const transport = Form.useWatch("transport", form) ?? initial.transport;
  const environment = Form.useWatch("environment", form) ?? initial.environment;
  const auth = Form.useWatch("auth", form) ?? initial.auth;
  const headerRows: Row[] = Form.useWatch("headers", form) ?? initial.headers ?? [];
  const dropBearer = Form.useWatch("dropBearer", form), dropArgs = Form.useWatch("dropArgs", form);
  const client = useQueryClient();
  const reportKey = [path, saved?.id, "candidate", saved?.draft?.revision];
  const report = useQuery({ queryKey: reportKey, enabled: !!saved?.draft,
    queryFn: () => api<McpTestReport | null>(path + "/" + saved!.id + "/test"),
    refetchInterval: q => testing || q.state.data?.state === "running" ? 900 : false });
  function splitUrl() {
    const raw = form.getFieldValue("url");
    if (typeof raw !== "string" || !URL.canParse(raw)) return;
    const url = new URL(raw);
    if (!url.search) return;
    const names = [...url.searchParams.keys()];
    if (new Set(names).size < names.length) {
      setUrlError("地址中包含重名参数，请逐项核对后填写。"); return;
    }
    const rows = new Map<string, Row>((form.getFieldValue("query") ?? []).map((row: Row) => [row.name, row]));
    for (const [name, value] of url.searchParams) {
      const existing = rows.get(name);
      rows.set(name, { ...existing, name, value, sensitive: privateMcpField(name) || !!existing?.sensitive, remove: false });
    }
    url.search = ""; setUrlError(""); setDirty(true); form.setFieldsValue({ url: url.href, query: [...rows.values()] });
  }
  const submit = useMutation({ mutationFn: async (test: boolean) => {
    if (urlError && transport === "http") throw new Error(urlError);
    const fields = await form.validateFields().catch((failure: { errorFields?: { errors: string[] }[]; outOfDate?: boolean }) => {
      const errors = failure.errorFields?.flatMap(field => field.errors);
      throw new Error(errors?.join(" · ") || (failure.outOfDate ? "输入已改变，请再次提交。" : "请核对配置字段。"));
    });
    let candidate = saved;
    if (dirty || !candidate?.draft) {
      const definition = configInput(fields, prior);
      candidate = saved ? await api<McpEntry>(path + "/" + saved.id + "/draft", "PUT", { name: fields.name, definition, revision: saved.revision })
        : await api<McpEntry>(path, "POST", { key: fields.key, name: fields.name, definition });
      setSaved(candidate); onSaved(candidate); setDirty(false);
      // Replace write-only inputs with presence indicators immediately after persistence.
      form.resetFields(); form.setFieldsValue(formValues(candidate));
    }
    if (test) {
      setTesting(true);
      try {
        const result = await api<McpTestReport>(path + "/" + candidate!.id + "/test", "POST", { revision: candidate!.draft!.revision });
        client.setQueryData([path, candidate!.id, "candidate", candidate!.draft!.revision], result);
      } finally { setTesting(false); }
    } else onPreview(candidate!);
  }, onError: error => {
    if (saved && "status" in error && error.status === 409) setConflict(true);
  } });
  const working = submit.isPending || reload.isPending, blocked = working || conflict;
  const close = () => { if (!working && !closing) {
    if (dirty) { setClosing(true); setDiscard(true); } else onClose();
  } };
  function acceptReview() {
    if (!review) return;
    const merged = reconcileFields(initial, form.getFieldsValue(true), formValues(review));
    form.setFieldsValue(merged);
    setSaved(review); setReview(undefined); setConflict(false); setDirty(true); submit.reset();
  }
  const result = report.data?.revision === saved?.draft?.revision ? report.data : null;
  return <><WorkDrawer open size={720} dirty={false} navigationDirty={dirty} navigationConfirming={closing} submitting={working} title={`配置 MCP · ${transport === "stdio" ? "stdio" : "HTTP"}`} onClose={close}
    footer={<div className="ms-mcp-editor-footer"><Typography.Text type="secondary">测试会保存当前候选，并绑定该修订。</Typography.Text><Space wrap>
      <Button disabled={working} onClick={close}>取消</Button>
      {permissions["mcp.test"] && <Button disabled={blocked} loading={testing} onClick={() => submit.mutate(true)}>{result?.state === "failed" && !dirty ? "重新测试" : "测试配置"}</Button>}
      <Button type="primary" loading={submit.isPending && !testing} disabled={blocked} onClick={() => submit.mutate(false)}>保存草稿</Button></Space></div>}>
    {conflict && <Alert type="warning" showIcon title={review ? `请核对服务器修订 ${review.revision}` : "MCP 已有变更，本次输入已保留"}
      description={<Space orientation="vertical" className="ms-full-width">
        {review ? <><Typography.Text strong>{review.draft?.name ?? review.name} · {review.draft ? "服务器候选" : "当前发布"}</Typography.Text>
          <Typography.Text>{configFor(review)?.description}</Typography.Text>
          {configFor(review) && <ConnectionDetails config={configFor(review)!}/>}
          <Typography.Text>保留本次修改，其余字段载入服务器现值。敏感值留空保留服务器现值，填写新值会替换，选择移除会删除。切换连接类型将采用所选类型的配置。</Typography.Text>
          <Button onClick={acceptReview}>已核对，保留本次修改</Button></> :
          <Button loading={reload.isPending} onClick={() => reload.mutate()}>读取最新配置</Button>}
        {reload.error && <Typography.Text type="danger">{reload.error.message}</Typography.Text>}
      </Space>}/>}
    <div inert={working} aria-busy={working}><Form form={form} layout="vertical" disabled={working} initialValues={initial} onFinish={() => { if (!blocked) submit.mutate(false); }} onValuesChange={() => { setDirty(true); submit.reset(); setUrlError(""); }}>
      <div className="ms-resource-columns">
        <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, max: 120 }]}><Input placeholder="例如企业知识库"/></Form.Item>
        <Form.Item name="key" label="资源标识" extra="创建后固定，API 使用独立资源 ID。" rules={saved ? [] : [{ required: true, pattern: new RegExp(systemResourceKeyPattern),
          message: "使用 1 至 64 个小写字母、数字、连字符或下划线，以字母或数字开头。" }]}><Input readOnly={!!saved} placeholder="例如 knowledge-base"/></Form.Item>
      </div>
      <Form.Item name="description" label="用途说明"><Input maxLength={1000} placeholder="描述此服务提供的能力"/></Form.Item>
      <Form.Item name="transport" label="连接类型"><Radio.Group options={[{ value: "http", label: "HTTP" }, { value: "stdio", label: "stdio" }]}/></Form.Item>
      {transport === "http" ? <>
        <Form.Item name="url" label="MCP 地址" extra="填写完整 Streamable HTTP 端点。" rules={[{ required: true, type: "url", max: 2048 }]}>
          <Input onBlur={splitUrl} placeholder="https://service.example.com/mcp"/>
        </Form.Item>
        {urlError && <Alert type="error" title={urlError}/>}
        <div className="ms-resource-columns"><Form.Item name="auth" label="身份认证"><Select options={[
          { value: "none", label: "无认证" }, { value: "bearer", label: "Bearer Token" }, { value: "headers", label: "自定义请求头" }]}/></Form.Item>
          {auth === "bearer" && <div><Form.Item name="bearer" label="Token"><Input.Password disabled={dropBearer} autoComplete="new-password"
            placeholder={prior?.transport === "http" && prior.hasBearer ? "已配置，留空保留" : "输入服务 Token"}/></Form.Item>
            {prior?.transport === "http" && prior.hasBearer && <Form.Item name="dropBearer" valuePropName="checked"><Checkbox>移除现有 Token（仅影响候选）</Checkbox></Form.Item>}</div>}</div>
        {prior?.transport === "http" && prior.missingLegacyQuery && <Form.Item name="clearMissingQuery" valuePropName="checked" extra="历史加密参数已不可用。请重新填写需要的参数，然后确认。"><Checkbox>使用当前参数并移除原隐藏参数</Checkbox></Form.Item>}
        {auth === "none" && headerRows.some(row => privateMcpField(row.name ?? "") && !row.remove) && <Alert type="warning" showIcon title="保存无认证候选将移除认证请求头。其他附加头会保留。"/>}
        <RowFields title="请求头" field="headers" form={form} onChange={() => setDirty(true)}/><RowFields title="URL 参数" field="query" form={form} onChange={() => setDirty(true)}/>
      </> : <>
        <Form.Item name="environment" label="运行环境"><Select options={[{ value: "default", label: "平台标准环境 · Node.js + Python / uv" }, { value: "custom", label: "指定兼容镜像" }]}/></Form.Item>
        {environment === "custom" && <Form.Item name="image" label="容器镜像" rules={[{ required: true }]} extra="镜像须提供 Node.js 和 /opt/mothership/mcp-runner.mjs 入口。"><Input placeholder="registry.example.com/mcp-runner:1.0"/></Form.Item>}
        <Form.Item name="command" label="启动命令" rules={[{ required: true, whitespace: true }]}><Input placeholder="例如 npx 或 uvx"/></Form.Item>
        <Form.Item name="args" label="参数（每行一个）" extra="按参数数组启动，不拼接 shell。"><Input.TextArea disabled={dropArgs} rows={3}
          placeholder={prior?.transport === "stdio" && prior.argsSensitive !== false && prior.argumentCount ? "敏感参数已配置，留空保留" : "-y\n@company/mcp-package"}/></Form.Item>
        <Form.Item name="argsSensitive" valuePropName="checked"><Checkbox>参数包含敏感值（整组只写）</Checkbox></Form.Item>
        {prior?.transport === "stdio" && (prior.argumentCount > 0 || prior.missingArgs) && <Form.Item name="dropArgs" valuePropName="checked"><Checkbox>移除原参数</Checkbox></Form.Item>}
        <RowFields title="环境变量" field="env" form={form} onChange={() => setDirty(true)}/>
      </>}
      <Alert type="info" showIcon title={saved ? "保存和测试仅更新候选，线上连接与使用授权保持原值。" : "新 MCP 默认无授权，可先测试和发布。"}/>
      {dirty && result && <Alert type="warning" showIcon title="配置已修改，原测试结果失效。发布前请重新测试。"/>}
      {!dirty && (result || testing) && <TestStages result={result} running={testing}/>}
      {!conflict && submit.error instanceof Error && <Alert type="error" showIcon title={submit.error.message}/>}
    </Form></div>
  </WorkDrawer><Modal open={discard} title="放弃尚未保存的输入？" okText="放弃输入" cancelText="继续编辑" onCancel={() => setDiscard(false)} onOk={onClose} afterClose={() => setClosing(false)}>
    关闭后会保留上次已保存的候选草稿。</Modal></>;
}
