import { Alert, Button, Checkbox, Empty, Modal, Select, Space, Spin, Tag, Typography } from "antd";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FailureText, type BrowserApi } from "@mothership/ui";
import { failureMessage, useT } from "@mothership/ui/i18n";
import type { ServiceBindings, ServiceLink } from "../contracts";
import { path } from "./management";

const endpoint = path + "/service-bindings";
type Update = { kind: "default" | "override" | "background"; id: string; provider: string | null; methods?: string[] };

/** 默认实现按契约分组；每一行独立显示请求版本、实际匹配结果和后台授权。 */
export function ServiceSettings({ api, disabled, refresh }: { api: BrowserApi; disabled: boolean; refresh(): void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: [endpoint], enabled: open, retry: false, refetchInterval: open ? 15000 : false,
    queryFn: ({ signal }) => api<ServiceBindings>(endpoint, "GET", undefined, signal) });
  const data = query.data;
  const save = useMutation({
    mutationFn: (update: Update) => api(endpoint, "PUT", { ...update, revision: data!.revision }),
    onSettled: async () => { refresh(); await query.refetch(); },
  });
  const groups = new Map<string, ServiceLink[]>();
  for (const link of data?.links ?? []) {
    const group = groups.get(link.contract);
    if (group) group.push(link);
    else groups.set(link.contract, [link]);
  }
  function select(link: ServiceLink, kind: "default" | "override", choices: ServiceLink["choices"]) {
    const global = kind === "default";
    const value = global ? data!.defaults[link.contract] : data!.overrides[link.id];
    const label = t(global ? "extensions.defaultProvider" : "extensions.consumerProvider");
    const options = choices.map(c => ({ value: c.id, label: global ? c.key : `${c.key} · ${c.version}` }));
    if (value && !choices.some(c => c.id === value)) options.push({ value, label: t("extensions.providerGone") });
    return <div className="console-ext-route">
      <span>{label}</span>
      <Select aria-label={`${global ? link.contract : link.key + "." + link.alias} ${label}`} disabled={busy}
        value={value ?? ""} options={[{ value: "", label: t(global ? "extensions.uniqueProvider" : "extensions.followDefault") }, ...options]}
        onChange={provider => save.mutate({ kind, id: link.id, provider: provider || null })} />
    </div>;
  }
  const busy = disabled || query.isLoading || !!query.error || save.isPending;
  const failure = query.error ?? save.error;
  return <>
    <Button disabled={disabled} onClick={() => { save.reset(); setOpen(true); }}>{t("extensions.serviceBindings")}</Button>
    <Modal open={open} title={t("extensions.serviceBindings")} footer={null} width={680} onCancel={() => setOpen(false)}>
      <div className="console-ext-bindings">
        {query.isLoading && <Spin />}
        {failure && <Alert type="error" showIcon title={<FailureText failure={failure} />} />}
        {data && !groups.size && <Empty description={t("extensions.noServiceRequests")} />}
        {data && !!groups.size && (data.pending || data.links.some(link => !link.runtimeOnly)) &&
          !data.links.some(link => link.previousFailure && link.status === "pending") && <Alert type={data.pending ? "warning" : "info"} showIcon
          title={t(data.pending ? "extensions.bindingsPending" : "extensions.bindingHelp")} />}
        {Array.from(groups, ([contract, links]) => {
          const editable = links.filter(link => !link.runtimeOnly);
          const choices = [...new Map(editable.flatMap(l => l.choices).map(c => [c.id, c])).values()];
          return <section key={contract}>
            <Typography.Title level={5}>{contract}</Typography.Title>
            {editable.length > 0 && select(editable[0]!, "default", choices)}
            {links.map(link => {
              const target = link.choices.find(c => c.id === link.provider);
              return <div className="console-ext-service" key={link.id}>
                <Space wrap>
                  <strong>{link.key} / {link.alias}</strong><code>{link.version}</code>
                  <Tag>{t(link.optional ? "extensions.optionalService" : "extensions.requiredService")}</Tag>
                </Space>
                {link.runtimeOnly && <Typography.Text type="secondary">
                  {t(link.runtimeOnly.reason === "rollback" ? "extensions.rollbackBinding" : "extensions.runningOnlyBinding",
                    { version: link.runtimeOnly.version })}
                </Typography.Text>}
                <div className="console-ext-route">
                  <span>{t("extensions.activeBinding")}</span>
                  <Typography.Text type={link.active && link.status !== "degraded" ? "success" : "secondary"}>
                    {link.active ? `${link.active.key} · ${link.active.version}` : t("extensions.noActiveBinding")}
                    {!!link.active?.background.length && ` · ${t("extensions.backgroundMethods")}: ${link.active.background.join(", ")}`}
                  </Typography.Text>
                </div>
                {link.status === "degraded" ? <Typography.Text type="warning">{t(link.runtimeOnly ? "extensions.runtimeBindingUnavailable" : "extensions.bindingDegraded")}</Typography.Text>
                  : link.status && (target || link.active) && <div className="console-ext-route">
                  <Typography.Text type={link.status === "failed" ? "danger" : "warning"}>
                    {t(link.status === "failed" ? "extensions.bindingFailed" : "extensions.pendingBinding")}
                  </Typography.Text>
                  <span>{target ? `${target.key} · ${target.version}` : t("extensions.noActiveBinding")}</span>
                </div>}
                <Typography.Text type="secondary">{link.methods.join(", ")}</Typography.Text>
                {link.diagnostic && <Alert type="warning" showIcon
                  title={failureMessage({ code: link.diagnostic.code, details: { params: link.diagnostic.params } })}
                  description={link.issue === "ambiguous" && t("extensions.chooseProvider")} />}
                {link.previousFailure && target && <Alert type="info" showIcon
                  title={t("extensions.applyProvider", { provider: target.key })}
                  description={t("extensions.lastBindingAttempt") + failureMessage({ code: link.previousFailure.code,
                    details: { params: link.previousFailure.params } })} />}
                {!link.runtimeOnly && select(link, "override", link.choices)}
                {!link.runtimeOnly && !!target?.background.length && <div className="console-ext-route">
                  <span>{t("extensions.backgroundMethods")}</span>
                  <Checkbox.Group disabled={busy} options={target.background} value={link.background}
                    onChange={methods => save.mutate({ id: link.id, kind: "background", provider: target.id, methods })} />
                </div>}
              </div>;
            })}
          </section>;
        })}
      </div>
    </Modal>
  </>;
}
