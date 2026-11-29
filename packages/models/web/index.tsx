import { Button, Tabs } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@mothership/ui";
import { modelsPath, type GatewayPageProps, type ModelList } from "./gateway-view";
import { ModelAccess, ModelEditor } from "./model-access";
import { PersonalQuotas } from "./personal-quotas";
import { AdminUsage } from "./usage";
import "./styles.css";

export { MyModelUsagePage, WorkbenchModelQuota } from "./usage";

/** The system administrator's entry point does not depend on an active organization. */
export function ModelsPage({ api }: GatewayPageProps) {
  const [tab, setTab] = useState("models");
  const [creating, setCreating] = useState(false);
  const listing = useQuery({ queryKey: [modelsPath], queryFn: ({ signal }) => api<ModelList>(modelsPath, "GET", undefined, signal) });
  return <section className="ms-page model-gateway">
    <PageHeader title="模型网关" description="统一接入企业模型、管理账号预算并查看平台用量。"
      extra={tab === "models" && <Button type="primary" disabled={listing.data?.configured !== true} onClick={() => setCreating(true)}>接入模型</Button>}/>
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "models", label: "模型接入", children: <ModelAccess api={api} listing={listing}/> },
      { key: "quotas", label: "个人配额", children: <PersonalQuotas api={api}/> },
      { key: "usage", label: "用量记录", children: <AdminUsage api={api}/> },
    ]}/>
    {creating && <ModelEditor api={api} close={() => setCreating(false)}/>}
  </section>;
}
