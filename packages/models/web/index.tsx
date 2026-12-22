import { useT } from "@mothership/ui/i18n";
import { Button, Tabs } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePermissions, PageHeader } from "@mothership/ui";
import { modelsPath, type GatewayPageProps, type ModelList } from "./gateway-view";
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
  const [tab, setTab] = useState(permissions["model.read"] ? "models" : permissions["budget.read"] ? "quotas" : "usage");
  const [creating, setCreating] = useState(false);
  const listing = useQuery({ queryKey: [modelsPath], enabled: !!permissions["model.read"], queryFn: ({ signal }) => api<ModelList>(modelsPath, "GET", undefined, signal) });
  return <section className="ms-page model-gateway">
    <PageHeader title={t("common.modelGateway")} description={t("models.connectModelsManagePersonalAndExtension")}
      extra={tab === "models" && permissions["model.create"] && <Button type="primary" disabled={listing.data?.configured !== true} onClick={() => setCreating(true)}>{t("models.connectModel")}</Button>}/>
    <Tabs activeKey={tab} onChange={setTab} items={[
      ...(permissions["model.read"] ? [{ key: "models", label: t("models.models"), children: <ModelAccess api={api} listing={listing}/> }] : []),
      ...(permissions["budget.read"] ? [{ key: "quotas", label: t("models.personalQuotas"), children: <PersonalQuotas api={api}/> }] : []),
      ...(permissions["budget.read"] ? [{ key: "extensions", label: t("models.extensionBudgets"), children: <ExtensionQuotas api={api}/> }] : []),
      ...(permissions["usage.read"] ? [{ key: "usage", label: t("models.usageRecords"), children: <AdminUsage api={api}/> }] : []),
    ]}/>
    {creating && <ModelEditor api={api} close={() => setCreating(false)}/>}
  </section>;
}
