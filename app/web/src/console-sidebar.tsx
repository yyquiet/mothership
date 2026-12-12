import { Button, Menu, Segmented, type MenuProps } from "antd";
import { Brand, ApartmentOutlined, TeamOutlined, CloudServerOutlined, ApiOutlined, ReadOutlined, LinkOutlined,
  RobotOutlined, ArrowUpOutlined, UserOutlined, SafetyOutlined, FolderOutlined, MenuFoldOutlined } from "@mothership/ui";
import { canManage, navigationGroups, pageLabels, pageMode, type ConsoleAccess, type ConsoleMode, type NavigationGroup,
  type NavigationPreferences, type Page } from "./console-navigation";

const icons = { "/users": <TeamOutlined/>, "/organizations": <ApartmentOutlined/>, "/members": <TeamOutlined/>,
  "/": <CloudServerOutlined/>, "/models": <ApiOutlined/>, "/knowledge": <ReadOutlined/>, "/skills": <ReadOutlined/>, "/mcp": <LinkOutlined/>,
  "/agents": <RobotOutlined/>, "/runtime": <CloudServerOutlined/>, "/sandbox-resources": <CloudServerOutlined/>,
  "/plugins": <FolderOutlined/>,
  "/workbench": <ArrowUpOutlined/>, "/model-usage": <UserOutlined/> };

type SidebarProps = {
  access: ConsoleAccess; current: Page; preferences: NavigationPreferences; mobile?: boolean;
  onPage: (page: Page) => void; onMode: (mode: ConsoleMode) => void;
  onGroups: (groups: NavigationGroup[]) => void;
  onToggle: () => void;
};

/** Renders separate task areas with controlled, independently collapsible navigation groups. */
export function ConsoleSidebar({ access, current, preferences, mobile = false, onPage, onMode, onGroups, onToggle }: SidebarProps) {
  const item = (page: Page) => ({ key: page, label: pageLabels[page], icon: icons[page] });
  const items: MenuProps["items"] = pageMode(current) === "work" ? [item("/workbench"), item("/model-usage")]
    : navigationGroups(access).map(group => {
      if (group.key === "users") return item("/users");
      const active = group.pages.includes(current) && !preferences.openGroups.includes(group.key);
      return { key: group.key, icon: group.key === "organization" ? <ApartmentOutlined/> : <FolderOutlined/>,
        label: <span className="sidebar-group-label">{group.key === "organization" ? "组织与访问" : "资源管理"}
          {active && <span className="sidebar-current-dot" aria-label="包含当前页面"/>}</span>,
        children: group.key === "resources" && group.pages.some(page => page === "/runtime" || page === "/sandbox-resources") ? [
          ...group.pages.filter(page => page !== "/runtime" && page !== "/sandbox-resources").map(item),
          { type: "group" as const, label: "运行资源", children: group.pages.filter(page => page === "/runtime" || page === "/sandbox-resources").map(item) },
        ] : group.pages.map(item) };
    });
  return <>
    {!mobile && <div className="sidebar-brand"><div className="sidebar-brand-row"><Brand/>
      <Button id="console-sidebar-collapse" className="sidebar-collapse" type="text" size="small" icon={<MenuFoldOutlined/>}
        aria-label="隐藏侧边栏" title="隐藏侧边栏" aria-controls="console-sidebar" aria-expanded={true} onClick={onToggle}/>
    </div><span>企业 Agent 平台</span></div>}
    {canManage(access) ? <Segmented className="console-mode-switch" block value={pageMode(current)} aria-label="切换工作与管理"
      options={[{ value: "work", label: <span><ArrowUpOutlined/>工作</span> },
        { value: "manage", label: <span><SafetyOutlined/>管理</span> }]} onChange={value => onMode(value as ConsoleMode)}/>
      : <div className="sidebar-work-label"><ArrowUpOutlined/>工作区</div>}
    <nav className="sidebar-navigation" aria-label={pageMode(current) === "work" ? "工作区导航" : "管理区导航"}>
      <Menu theme="dark" mode="inline" inlineIndent={18} items={items} selectedKeys={[current]} openKeys={preferences.openGroups}
        onOpenChange={keys => onGroups(keys.filter((key): key is NavigationGroup => key === "organization" || key === "resources"))}
        onClick={({ key }) => onPage(key as Page)}/>
    </nav>
  </>;
}
