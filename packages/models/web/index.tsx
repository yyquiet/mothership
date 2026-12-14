import { Button, Tabs } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePermissions, PageHeader } from "@mothership/ui";
import { modelsPath, type GatewayPageProps, type ModelList } from "./gateway-view";
import { ModelAccess, ModelEditor } from "./model-access";
import { PersonalQuotas } from "./personal-quotas";
import { AdminUsage } from "./usage";
import { ExtensionQuotas } from "./extension-quotas";
export { ExtensionModelSummary } from "./extension-quotas";
import "./styles.css";

export { MyModelUsagePage, WorkbenchModelQuota } from "./usage";

/** The system administrator's entry point does not depend on an active organization. */
export function ModelsPage({ api }: GatewayPageProps) {
  const permissions = usePermissions();
  const [tab, setTab] = useState(permissions["model.read"] ? "models" : permissions["budget.read"] ? "quotas" : "usage");
  const [creating, setCreating] = useState(false);
  const listing = useQuery({ queryKey: [modelsPath], enabled: !!permissions["model.read"], queryFn: ({ signal }) => api<ModelList>(modelsPath, "GET", undefined, signal) });
  return <section className="ms-page model-gateway">
    <PageHeader title="模型网关" description="统一接入企业模型、管理个人和扩展预算并查看平台用量。"
      extra={tab === "models" && permissions["model.create"] && <Button type="primary" disabled={listing.data?.configured !== true} onClick={() => setCreating(true)}>接入模型</Button>}/>
    <Tabs activeKey={tab} onChange={setTab} items={[
      ...(permissions["model.read"] ? [{ key: "models", label: "模型接入", children: <ModelAccess api={api} listing={listing}/> }] : []),
      ...(permissions["budget.read"] ? [{ key: "quotas", label: "个人配额", children: <PersonalQuotas api={api}/> }] : []),
      ...(permissions["budget.read"] ? [{ key: "extensions", label: "扩展预算", children: <ExtensionQuotas api={api}/> }] : []),
      ...(permissions["usage.read"] ? [{ key: "usage", label: "用量记录", children: <AdminUsage api={api}/> }] : []),
    ]}/>
    {creating && <ModelEditor api={api} close={() => setCreating(false)}/>}
  </section>;
}
