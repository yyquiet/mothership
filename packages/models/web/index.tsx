import { useT } from "@mothership/ui/i18n";
import { Button, Dropdown, Segmented, Tabs } from "antd";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePermissions, useResourceSnapshot, PlusOutlined, RightOutlined, PageHeader } from "@mothership/ui";
import { count, modelsPath, type GatewayPageProps, type ModelList } from "./gateway-view";
import { ModelAccess, ModelEditor } from "./model-access";
import { PersonalQuotas } from "./personal-quotas";
import { AdminUsage } from "./usage";
import { ExtensionQuotas } from "./extension-quotas";
export { ExtensionModelSummary, ExtensionQuotas } from "./extension-quotas";
import "./styles.css";

export { MyModelUsagePage, WorkbenchModelQuota } from "./usage";

/** The system administrator's entry point does not depend on an active organization. */
export function ModelsPage({ api }: GatewayPageProps) {
  const t = useT();
  const permissions = usePermissions();
  const [tab, setTab] = useState<string>();
  const [createdId, setCreatedId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const listing = useQuery({ queryKey: [modelsPath], enabled: !!permissions["model.read"], queryFn: ({ signal }) => api<ModelList>(modelsPath, "GET", undefined, signal) });
  const { data: catalog } = useResourceSnapshot(listing, useQueryClient(), [modelsPath]);
  const sections = [
    ...(permissions["model.read"] ? [{
      key: "models", shortLabel: t("common.models"), label: <span className="model-tab-label">{t("models.modelManagement")}
        {catalog && <span className="model-tab-count">{count(catalog.models.length)}</span>}</span>,
      children: <ModelAccess api={api} listing={listing} catalog={catalog} createdId={createdId} onRevealed={() => setCreatedId(undefined)}/>,
    }] : []),
    ...(permissions["budget.read"] ? [
      { key: "quotas", shortLabel: t("models.quotasShort"), label: t("models.personalQuotas"), children: <PersonalQuotas api={api}/> },
      { key: "extensions", shortLabel: t("models.budgetsShort"), label: t("models.extensionBudgets"), children: <ExtensionQuotas api={api}/> },
    ] : []),
    ...(permissions["usage.read"] ? [{ key: "usage", shortLabel: t("models.usage"), label: t("models.usageRecords"), children: <AdminUsage api={api}/> }] : []),
  ];
  const current = sections.find(section => section.key === tab) ?? sections[0];
  const connect = permissions["model.read"] && permissions["model.create"] && <Button type="primary" icon={<PlusOutlined aria-hidden="true"/>}
    aria-label={t("models.connectModel")} title={t("models.connectModel")}
    disabled={catalog?.configured !== true} onClick={() => setCreating(true)}>
    <span className="model-action-label">{t("models.connectModel")}</span>
  </Button>;
  const switcher = sections.length > 1 && current && <>
    <Segmented className="model-views" aria-label={t("common.modelGateway")} value={current.key} onChange={setTab}
      options={sections.map(({ key, label }) => ({ value: key, label }))}/>
    <Dropdown trigger={["click"]} autoFocus menu={{
      selectable: true, selectedKeys: [current.key], onClick: ({ key }) => setTab(key),
      items: sections.map(({ key, label }) => ({ key, label })),
    }}>
      <Button className="model-view-menu" aria-haspopup="menu">
        <span className="model-view-label">{current.label}</span>
        <span className="model-view-short">{current.shortLabel}</span>
        <RightOutlined rotate={90} aria-hidden="true"/>
      </Button>
    </Dropdown>
  </>;
  return <section className="ms-page model-gateway">
    <PageHeader resourceType="model" title={t("common.modelGateway")} description={t("models.manageModelAccessAndUsage")}
      extra={(connect || switcher) && <div className="model-gateway-actions">{connect}{switcher}</div>}/>
    {/* Mount panels on first visit and retain their filters and drafts when switching views. */}
    <Tabs className="model-gateway-tabs" activeKey={current?.key} onChange={setTab} items={sections} tabBarStyle={{ display: "none" }}/>
    {creating && <ModelEditor api={api} close={() => setCreating(false)} onCreated={id => {
      setCreatedId(id);
      setTab("models");
    }}/>}
  </section>;
}
