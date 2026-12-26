import { translate } from "@mothership/ui/i18n";
import { SchedulerPage } from "@mothership/scheduler/web";
import { AgentsPage } from "@mothership/agents/web";
import { McpPage } from "@mothership/mcp/web";
import { SkillsPage } from "@mothership/skills/web";
import { PluginsPage } from "@mothership/plugins/web";
import { ExtensionModelSummary, ExtensionQuotas, ModelsPage, MyModelUsagePage } from "@mothership/models/web";
import { KnowledgePage } from "@mothership/knowledge/web";
import { Alert, Button, Empty } from "antd";
import { EnterpriseDirectories, MembersPage, UserManagementPage, type Organization } from "@mothership/identity/web";
import { RuntimePage, SandboxesPage } from "@mothership/sandboxes/web";
import { ConsoleExtensionsPage, ExtensionView, extensionSlots, type useCatalog } from "@mothership/console-extensions/web";
import { ExtensionResourcesPage } from "@mothership/extension-resources/web";
import { PageHeader, type BrowserApi } from "@mothership/ui";
import type { AccountActor } from "./account-identity";
import { Workbench } from "./workbench";
import { basePage, type BasePage, type ConsoleAccess, type Page } from "./console-navigation";
import { navigationIcon } from "./console-sidebar";

interface PlatformProps {
  api: BrowserApi;
  actor: AccountActor;
  organizations: Organization[];
  path: Page;
  schedulerOwner?: string;
  openSchedules?: (installation: string) => void;
  dynamic: NonNullable<ConsoleAccess["dynamic"]>;
  onPage: (page: Page) => void;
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
  "/knowledge": ({ api, catalog }) => (
    <KnowledgePage api={api} detailTabs={knowledgeId =>
      extensionSlots(api, catalog.items, "knowledge.detail.tabs", { knowledgeId }).map(({ key, label, icon, children }) => ({
        key, label, children, destroyOnHidden: true,
        icon: icon && <span aria-hidden="true">{navigationIcon(icon)}</span>,
      }))
    } />
  ),
  "/enterprise-directories": ({ api }) => <EnterpriseDirectories api={api} />,
  "/extension-resources": extensionPage,
  "/scheduler": ({ api, schedulerOwner }) => <SchedulerPage api={api} initialOwner={schedulerOwner} key={schedulerOwner} />,
  "/console-extensions": ({ api, actor, openSchedules }) => <ConsoleExtensionsPage api={api} userId={actor.userId} openSchedules={openSchedules}
    repair={(kind, id) => kind === "budget" ? <ExtensionQuotas api={api}/> : kind === "models" ? <ModelsPage api={api}/> :
      openSchedules && <SchedulerPage api={api} initialOwner={id}/>}
    models={id => <ExtensionModelSummary api={api} id={id}/>} />,
  "/extensions": extensionPage,
} satisfies Record<Exclude<BasePage, "/organizations" | "/" | "/members" | "/workbench">, (props: PlatformProps) => React.ReactNode>;

/** These entries only mount after the selected organization has been resolved. */
export const memberPages = {
  "/": ({ api, org }) => <SandboxesPage key={org.id} organizationName={org.name} memberId={org.memberId} api={api} organizationId={org.id} />,
  "/members": ({ api, org, workspaces }) => <MembersPage key={org.id} api={api} organization={org} workspaces={workspaces} />,
  "/workbench": ({ api, org, reconnect, enterAfterStart }) => (
    <Workbench key={org.id} api={api} organizationId={org.id} organizationName={org.name} reconnect={reconnect} enterAfterStart={enterAfterStart} />
  ),
} satisfies Record<"/" | "/members" | "/workbench", (props: MemberProps) => React.ReactNode>;

/** Old collection URLs offer only the currently admitted destinations, never an unrestricted resource view. */
function extensionPage({ api, path, catalog, dynamic, onPage }: PlatformProps) {
  const base = basePage(path);
  if (path === base) {
    const choices = [...dynamic].filter(([url]) => basePage(url) === base);
    const types = choices.flatMap(([, entry]) => entry.resource ? [entry.resource] : []);
    return <div className="extension-choices ms-page">
      {base === "/extension-resources" ? <ExtensionResourcesPage api={api} types={types}
        onSelectType={type => onPage(`/extension-resources/${type}`)}/> : <>
        <PageHeader title={translate("console.selectAnEnterprisePage")} description={translate("console.providedByAnEnterpriseExtension")}/>
        {choices.length ? <div className="ms-extension-options">
          {choices.map(([url, entry]) => <Button key={url} onClick={() => onPage(url)}>{entry.label} · {entry.key}</Button>)}
        </div> : <Empty description={translate("console.noPagesAvailable")}/>}
      </>}
      <div><Button onClick={() => onPage("/workbench")}>{translate("console.backToWorkspace")}</Button></div>
    </div>;
  }
  const entry = dynamic.get(path);
  if (entry?.view) return <ExtensionView api={api} path={entry.view} resourceType={entry.resource?.type} {...catalog}/>;
  if (!entry?.resource || entry.resource.pageKey) return <Alert type="warning" title={translate("console.unavailableOrAccessDenied")}/>;
  const resource = entry.resource;
  return <ExtensionResourcesPage api={api} type={resource.type} types={[resource]}/>;
}
