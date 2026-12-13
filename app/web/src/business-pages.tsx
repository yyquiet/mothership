import { AgentsPage } from "@mothership/agents/web";
import { McpPage } from "@mothership/mcp/web";
import { SkillsPage } from "@mothership/skills/web";
import { PluginsPage } from "@mothership/plugins/web";
import { ModelsPage, MyModelUsagePage } from "@mothership/models/web";
import { KnowledgePage } from "@mothership/knowledge/web";
import { MembersPage, UserManagementPage, type Organization } from "@mothership/identity/web";
import { RuntimePage, SandboxesPage } from "@mothership/sandboxes/web";
import { ConsoleExtensionsPage, ExtensionView, extensionTabs, type useCatalog } from "@mothership/console-extensions/web";
import { ExtensionResourcesPage } from "@mothership/extension-resources/web";
import type { BrowserApi } from "@mothership/ui";
import type { AccountActor } from "./account-identity";
import { Workbench } from "./workbench";
import type { Page } from "./console-navigation";

interface PlatformProps {
  api: BrowserApi;
  actor: AccountActor;
  organizations: Organization[];
  path: string;
  catalog: ReturnType<typeof useCatalog>;
}
interface MemberProps {
  api: BrowserApi;
  org: Organization;
  workspaces: React.ComponentProps<typeof MembersPage>["workspaces"];
  reconnect: React.ComponentProps<typeof Workbench>["reconnect"];
  enterAfterStart: boolean;
}

/** Context comes from the shell. Business pages retain ownership of their API calls and forms. */
export const businessPages = {
  "/users": ({ api, actor, organizations }) => (
    <UserManagementPage api={api} platformRoles={actor.platformRoles ?? []} organizations={organizations} />
  ),
  "/runtime": ({ api }) => <RuntimePage api={api} kind="workspace" />,
  "/sandbox-resources": ({ api }) => <RuntimePage api={api} kind="tool" />,
  "/models": ({ api }) => <ModelsPage api={api} />,
  "/model-usage": ({ api }) => <MyModelUsagePage api={api} />,
  "/skills": ({ api }) => <SkillsPage api={api} />,
  "/mcp": ({ api }) => <McpPage api={api} />,
  "/agents": ({ api }) => <AgentsPage api={api} />,
  "/plugins": ({ api }) => <PluginsPage api={api} />,
  "/knowledge": ({ api, catalog }) => <KnowledgePage api={api} detailTabs={(id) => extensionTabs(api, catalog.items, id)} />,
  "/extension-resources": ({ api }) => <ExtensionResourcesPage api={api} />,
  "/console-extensions": ({ api }) => <ConsoleExtensionsPage api={api} />,
  "/extensions": ({ api, catalog, path }) => <ExtensionView api={api} path={path} {...catalog} />,
} satisfies Record<Exclude<Page, "/organizations" | "/" | "/members" | "/workbench">, (props: PlatformProps) => React.ReactNode>;

/** These entries only mount after the selected organization has been resolved. */
export const memberPages = {
  "/": ({ api, org }) => <SandboxesPage key={org.id} memberId={org.memberId} api={api} organizationId={org.id} />,
  "/members": ({ api, org, workspaces }) => <MembersPage key={org.id} api={api} organization={org} workspaces={workspaces} />,
  "/workbench": ({ api, org, reconnect, enterAfterStart }) => (
    <Workbench key={org.id} api={api} organizationId={org.id} reconnect={reconnect} enterAfterStart={enterAfterStart} />
  ),
} satisfies Record<"/" | "/members" | "/workbench", (props: MemberProps) => React.ReactNode>;
