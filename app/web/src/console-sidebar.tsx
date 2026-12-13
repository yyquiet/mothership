import { useEffect, useRef } from "react";
import { Button, Menu, Segmented, type MenuProps } from "antd";
import { Brand, ApartmentOutlined, TeamOutlined, CloudServerOutlined, ApiOutlined, ReadOutlined, LinkOutlined,
  RobotOutlined, ArrowUpOutlined, UserOutlined, SafetyOutlined, FolderOutlined, MenuFoldOutlined,
  LineChartOutlined, FileTextOutlined, AppstoreOutlined, BlockOutlined, SettingOutlined } from "@mothership/ui";
import { groupInfo, navigationGroups, pageInfo, pageMode, type ConsoleAccess, type ConsoleMode, type NavigationGroup,
  type NavigationPreferences, type Page } from "./console-navigation";

const icons = { TeamOutlined, ApartmentOutlined, CloudServerOutlined, ApiOutlined, ReadOutlined, LinkOutlined,
  RobotOutlined, FolderOutlined, ArrowUpOutlined, UserOutlined, LineChartOutlined, FileTextOutlined,
  AppstoreOutlined, BlockOutlined, SettingOutlined, SafetyOutlined };

function icon(name?: string) {
  const Icon = name && Object.hasOwn(icons, name) ? icons[name as keyof typeof icons] : FolderOutlined;
  return <Icon/>;
}

type SidebarProps = {
  access: ConsoleAccess; current: Page; preferences: NavigationPreferences; mobile?: boolean;
  onPage: (page: Page) => void; onMode: (mode: ConsoleMode) => void;
  onGroups: (groups: NavigationGroup[]) => void;
  onToggle: () => void;
};

/** Renders separate task areas with controlled, independently collapsible navigation groups. */
export function ConsoleSidebar({ access, current, preferences, mobile = false, onPage, onMode, onGroups, onToggle }: SidebarProps) {
  const item = (page: Page) => {
    const info = pageInfo(page, access);
    return { key: page, label: <span title={info.label}>{info.label}</span>, icon: icon(info.icon) };
  };
  const nav = useRef<HTMLElement>(null);
  const groups = navigationGroups(access);
  const pageCount = groups.reduce((sum, group) => sum + group.pages.length, 0);
  // Async contributions can push a deep-linked item below the fixed sidebar.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      nav.current?.querySelector(".ant-menu-item-selected")?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [current, pageCount, preferences.sidebarHidden]);
  const open = preferences.openGroups.filter(key => groups.some(group => group.key === key));
  const items: MenuProps["items"] = pageMode(current) === "work" ? [item("/workbench"), item("/model-usage")]
    : groups.map(group => {
      if (group.key.startsWith("/")) return item(group.pages[0]);
      const key = group.key as NavigationGroup;
      const info = groupInfo(key, access);
      const active = group.pages.includes(current) && !open.includes(key);
      const runtime = group.pages.findIndex(page => page === "/runtime" || page === "/sandbox-resources");
      return { key, icon: icon(info.icon),
        label: <span className="sidebar-group-label"><span title={info.title}>{info.title}</span>
          {active && <span className="sidebar-current-dot" aria-label="包含当前页面"/>}</span>,
        children: runtime < 0 ? group.pages.map(item) : [
          ...group.pages.slice(0, runtime).map(item),
          { type: "group" as const, label: "运行资源", children: group.pages.slice(runtime).map(item) },
        ] };
    });
  return <>
    {!mobile && <div className="sidebar-brand"><div className="sidebar-brand-row"><Brand/>
      <Button id="console-sidebar-collapse" className="sidebar-collapse" type="text" size="small" icon={<MenuFoldOutlined/>}
        aria-label="隐藏侧边栏" title="隐藏侧边栏" aria-controls="console-sidebar" aria-expanded={true} onClick={onToggle}/>
    </div><span>企业 Agent 平台</span></div>}
    {groups.length ? <Segmented className="console-mode-switch" block value={pageMode(current)} aria-label="切换工作与管理"
      options={[{ value: "work", label: <span><ArrowUpOutlined/>工作</span> },
        { value: "manage", label: <span><SafetyOutlined/>管理</span> }]} onChange={value => onMode(value as ConsoleMode)}/>
      : <div className="sidebar-work-label"><ArrowUpOutlined/>工作区</div>}
    <nav ref={nav} className="sidebar-navigation" aria-label={pageMode(current) === "work" ? "工作区导航" : "管理区导航"}>
      <Menu theme="dark" mode="inline" inlineIndent={18} items={items} selectedKeys={[current]} openKeys={open}
        onOpenChange={keys => onGroups(keys as NavigationGroup[])} onClick={({ key }) => onPage(key as Page)}/>
    </nav>
  </>;
}
