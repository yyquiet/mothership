import { useT } from "@mothership/ui/i18n";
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
  const t = useT();
  const client = useQueryClient();
  const disabledReason = (next: OrganizationIds, users: string[]) => !configured ? t("knowledge.knowledgeModuleDisabledAccessCannotBe")
    : !serviceReady && !isGrantReduction(entry.organizationIds, next, entry.userIds, users) ? t("knowledge.serviceNotReadyYouCanOnly") : undefined;
  return <OrganizationGrantDrawer api={api} path={knowledgePath} open entry={{ ...entry, name: knowledgeName(entry) }} onClose={onClose}
    disabledReason={disabledReason}
    checkImpact={(current, organizationIds, userIds) => api<ResourceDependencyImpact[]>(`${knowledgePath}/${current.id}/impact`, "POST", { organizationIds, userIds, revision: current.revision })}
    onSave={(current, organizationIds, userIds) => {
      const reason = disabledReason(organizationIds, userIds);
      if (reason) throw new Error(reason);
      return api<KnowledgeEntry>(`${knowledgePath}/${current.id}/organizations`, "PATCH", { organizationIds, userIds, revision: current.revision });
    }}
    onSaved={async () => { await client.invalidateQueries({ queryKey: [knowledgePath] }); }}/ >;
}
