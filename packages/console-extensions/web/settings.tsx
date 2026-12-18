import { App, Alert, Button, Form, Input, InputNumber, Select, Space, Spin, Switch, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FailureText, WorkDrawer, type BrowserApi } from "@mothership/ui";
import { currentLanguage, MessageError, translate, useT } from "@mothership/ui/i18n";
import type { ConfigField, ConfigScope, Manifest } from "@mothership/console-sdk";
import type { ConfigurationView } from "@mothership/console-sdk/web";
import { extensionText } from "../contracts";
import { path } from "./management";

type Target = { id: string; generation: string; organizationId?: string; locales?: Manifest["locales"] };
const labels = { platform: "extensions.platformSettings", organization: "extensions.organizationSettings", user: "extensions.userSettings" } as const;

/** 自定义设置页和自动表单共用目标、代次和修订约束，不从扩展接受归属 ID。 */
export function configurationClient(api: BrowserApi, target: Target, scope: ConfigScope) {
  if (!Object.hasOwn(labels, scope) || (scope === "organization" && !target.organizationId))
    throw new MessageError("extensions.actionUnavailableOrInvocationMismatch");
  const url = `/api/v1/extensions/${target.id}/configurations/${scope}` +
    (scope === "organization" ? "?organizationId=" + encodeURIComponent(target.organizationId!) : "");
  const headers = { "X-Mothership-Generation": target.generation };
  return {
    url,
    read: (signal?: AbortSignal) => api<ConfigurationView>(url, "GET", undefined, signal, headers),
    update: (revision: number, values: Record<string, unknown>, signal?: AbortSignal) =>
      api<{ revision: number }>(url, "PUT", { revision, values }, signal, headers),
  };
}

function control(field: ConfigField, configured: boolean) {
  switch (field.type) {
    case "secret": return <Input.Password autoComplete="new-password" placeholder={configured ? translate("extensions.keepSecret") : undefined} />;
    case "boolean": return <Switch />;
    case "number": return <InputNumber min={field.min} max={field.max} className="ms-full-width" />;
    case "multiSelect": case "select": return <Select mode={field.type === "multiSelect" ? "multiple" : undefined}
      options={field.options.map(value => ({ value, label: value }))} />;
    case "json": return <Input.TextArea rows={5} />;
    case "string": return <Input maxLength={8192} />;
  }
}

function Editor({ api, target, scope, close }: { api: BrowserApi; target: Target; scope: ConfigScope; close(): void }) {
  const t = useT();
  const { message } = App.useApp();
  const cache = useQueryClient();
  const [form] = Form.useForm();
  const client = configurationClient(api, target, scope);
  // 编辑期间固定首次读取的修订，窗口重新聚焦不能把旧表单套用到新修订。
  const query = useQuery({ queryKey: [client.url, target.generation], gcTime: 0, staleTime: Infinity, retry: false,
    queryFn: ({ signal }) => client.read(signal) });
  const data = query.data;
  const save = useMutation({
    mutationFn: async () => {
      const values: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(data!.fields)) {
        if (!form.isFieldTouched(key)) continue;
        const value = form.getFieldValue(key);
        if (field.type === "secret" && !value) continue;
        if (field.type === "json") {
          try { values[key] = JSON.parse(value); }
          catch { throw new MessageError("extensions.invalidJson"); }
          // 编辑器为方便阅读加了缩进，限制仅针对与服务端相同的紧凑表示。
          if (JSON.stringify(values[key]).length > 8192) throw new MessageError("extensions.jsonTooLong");
        } else values[key] = value;
      }
      const keys = Object.keys(values);
      if (!keys.length) return;
      await client.update(data!.revision, values);
      return keys.some(k => data!.fields[k]!.apply === "restart");
    },
    onSuccess(restart) {
      if (restart === undefined) return close();
      void message.success(t(restart ? "extensions.savedRestartTheConsoleToApply" : "extensions.settingsSaved"));
      void cache.invalidateQueries({ queryKey: [path] });
      close();
    },
  });
  const failure = query.error ?? save.error;
  return <WorkDrawer open title={t(labels[scope])} onClose={close} submitting={save.isPending}
    submitButtonProps={{ disabled: !data }} onSubmit={() => form.submit()}>
    {query.isPending && <Spin />}
    {failure && <Alert showIcon type="error" title={<FailureText failure={failure} />} />}
    {data && <Form form={form} layout="vertical" disabled={save.isPending} onFinish={() => save.mutate()}
      initialValues={Object.fromEntries(Object.entries(data.values).map(([k, v]) => [k, data.fields[k]?.type === "json" ? JSON.stringify(v, null, 2) : v]))}>
      {Object.entries(data.fields).map(([key, field]) => <Form.Item key={key} name={key} required={field.required}
        valuePropName={field.type === "boolean" ? "checked" : "value"}
        label={<Space wrap>{extensionText(target.locales, currentLanguage(), "config." + key, field.title)}
          {field.apply === "restart" && <Tag>{t(data.pending.includes(key) ? "extensions.pendingValue" : "extensions.restartField")}</Tag>}
        </Space>}>
        {control(field, data.configured.includes(key))}
      </Form.Item>)}
    </Form>}
  </WorkDrawer>;
}

/** 入口只来自服务端核验过的作用域，不接受业务页面指定归属。 */
export function Settings({ api, target, scopes }: { api: BrowserApi; target: Target; scopes?: ConfigScope[] }) {
  const t = useT();
  const [selected, select] = useState<ConfigScope>();
  if (!scopes?.length) return null;
  return <Space wrap>
    {scopes.map(scope => <Button key={scope} onClick={() => select(scope)}>{t(labels[scope])}</Button>)}
    {selected && scopes.includes(selected) && <Editor api={api} target={target} scope={selected} close={() => select(undefined)} />}
  </Space>;
}
