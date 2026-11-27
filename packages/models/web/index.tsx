import { Tabs } from "antd";
import { PageHeader } from "@mothership/ui";
import type { GatewayPageProps } from "./gateway-view";
import { ModelAccess } from "./model-access";
import { PersonalQuotas } from "./personal-quotas";
import { AdminUsage } from "./usage";
import "./styles.css";

export { MyModelUsagePage, WorkbenchModelQuota } from "./usage";

/** The system administrator's entry point does not depend on an active organization. */
export function ModelsPage({ api }: GatewayPageProps) {
  return <section className="ms-page model-gateway">
    <PageHeader title="模型网关" description="统一接入企业模型、管理账号预算并查看平台用量。"/>
    <Tabs defaultActiveKey="models" items={[
      { key: "models", label: "模型接入", children: <ModelAccess api={api}/> },
      { key: "quotas", label: "个人配额", children: <PersonalQuotas api={api}/> },
      { key: "usage", label: "用量记录", children: <AdminUsage api={api}/> },
    ]}/>
  </section>;
}
