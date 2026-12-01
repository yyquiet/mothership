import { useQueryClient } from "@tanstack/react-query";
import { OrganizationGrantDrawer } from "@mothership/publications/web";
import type { OrganizationIds, ResourceDependencyImpact } from "@mothership/publications/contracts";
import type { BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry } from "../contracts";
import { isGrantReduction, knowledgeName, knowledgePath } from "./view";

/** Reuses the platform grant workflow while preserving knowledge availability and revision checks. */
export function KnowledgeGrantDrawer({ api, entry, onClose, configured, serviceReady }: {
  api: BrowserApi; entry: KnowledgeEntry; onClose: () => void; configured: boolean; serviceReady: boolean;
}) {
  const client = useQueryClient();
  const disabledReason = (next: OrganizationIds) => !configured ? "知识库模块未启用，暂不能修改授权。"
    : !serviceReady && !isGrantReduction(entry.organizationIds, next) ? "服务未就绪，只能收窄现有组织授权。" : undefined;
  return <OrganizationGrantDrawer api={api} path={knowledgePath} open entry={{ ...entry, name: knowledgeName(entry) }} onClose={onClose}
    disabledReason={disabledReason}
    checkImpact={(current, organizationIds) => api<ResourceDependencyImpact[]>(`${knowledgePath}/${current.id}/impact`, "POST", { organizationIds, revision: current.revision })}
    onSave={(current, organizationIds) => {
      const reason = disabledReason(organizationIds);
      if (reason) throw new Error(reason);
      return api<KnowledgeEntry>(`${knowledgePath}/${current.id}/organizations`, "PUT", { organizationIds, revision: current.revision });
    }}
    onSaved={async () => { await client.invalidateQueries({ queryKey: [knowledgePath] }); }}/ >;
}
