import { Alert, Button, Checkbox, Empty, Modal, Select, Space, Spin, Tag, Typography } from "antd";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FailureText, type BrowserApi } from "@mothership/ui";
import { failureMessage, useT } from "@mothership/ui/i18n";
import type { ServiceBindings, ServiceLink } from "../contracts";
import { path } from "./management";

const endpoint = path + "/service-bindings";
type Update = { kind: "provider"; id: string; provider: string | null }
  | { kind: "background"; id: string; provider: string; methods: string[] };

/** 分组只用于展示，每次操作只修改当前调用方的一个别名。 */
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
  function select(link: ServiceLink) {
    const label = t("extensions.consumerProvider");
    const options = link.choices.map(c => ({ value: c.id, label: `${c.key} · ${c.version}` }));
    if (link.optional) options.push({ value: "", label: t("extensions.disableBinding") });
    const missing = link.provider && !link.choices.some(c => c.id === link.provider);
    return <div className="console-ext-route">
      <span>{label}</span>
      <Select aria-label={link.key + "." + link.alias + " " + label} disabled={busy || !options.length}
        value={missing ? undefined : link.provider === null ? "" : link.provider} options={options}
        placeholder={t(missing ? "extensions.providerGone" : "extensions.selectProvider")}
        onChange={provider => save.mutate({ kind: "provider", id: link.id, provider: provider || null })} />
    </div>;
  }
  const busy = disabled || query.isLoading || !!query.error || save.isPending;
  const failure = query.error ?? save.error;
  return <>
    <Button disabled={disabled} onClick={() => setOpen(true)}>{t("extensions.serviceBindings")}</Button>
    <Modal open={open} title={t("extensions.serviceBindings")} footer={null} width={680}
      closable={!save.isPending} keyboard={!save.isPending} mask={{ closable: !save.isPending }} onCancel={() => {
        if (save.isPending) return;
        setOpen(false);
        save.reset();
      }}>
      <div className="console-ext-bindings" aria-busy={save.isPending}>
        {(query.isLoading || save.isPending) && <Spin />}
        {failure && <Alert type="error" showIcon title={<FailureText failure={failure} />} />}
        {data && !groups.size && <Empty description={t("extensions.noServiceRequests")} />}
        {data && (data.pending || data.links.some(link => !link.runtimeOnly)) && <Alert type={data.pending ? "warning" : "info"} showIcon
          title={t(data.pending ? "extensions.bindingsPending" : "extensions.bindingHelp")} />}
        {Array.from(groups, ([contract, links]) => {
          return <section key={contract}>
            <Typography.Title level={5}>{contract}</Typography.Title>
            {links.map(link => {
              const target = link.choices.find(c => c.id === link.provider);
              return <div className="console-ext-service" key={link.id}>
                <Space wrap>
                  <strong>{link.key} / {link.alias}</strong><code>{link.version}</code>
                  <Tag>{t(link.optional ? "extensions.optionalService" : "extensions.requiredService")}</Tag>
                </Space>
                {link.runtimeOnly && <Typography.Text type="secondary">
                  {t("extensions.runningOnlyBinding", { version: link.runtimeOnly.version })}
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
                  <span>{target ? `${target.key} · ${target.version}` : t("extensions.noActiveBinding")}
                    {!!link.background.length && ` · ${t("extensions.backgroundMethods")}: ${link.background.join(", ")}`}
                  </span>
                </div>}
                <Typography.Text type="secondary">{link.methods.join(", ")}</Typography.Text>
                {link.diagnostic && <Alert type="warning" showIcon
                  title={failureMessage({ code: link.diagnostic.code, details: { params: link.diagnostic.params } })}
                  description={link.issue === "ambiguous" && t("extensions.chooseProvider")} />}
                {link.previousFailure && target && <Alert type="info" showIcon
                  title={t("extensions.applyProvider", { provider: target.key })}
                  description={t("extensions.lastBindingAttempt") + failureMessage({ code: link.previousFailure.code,
                    details: { params: link.previousFailure.params } })} />}
                {!link.runtimeOnly && select(link)}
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
