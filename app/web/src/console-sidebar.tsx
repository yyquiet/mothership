import { useT } from "@mothership/ui/i18n";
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

/** 侧栏和快捷操作共用宿主的图标白名单。 */
export function navigationIcon(name?: string) {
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
  const t = useT();
  const item = (page: Page) => {
    const info = pageInfo(page, access);
    return { key: page, label: <span title={info.label}>{info.label}</span>, icon: navigationIcon(info.icon) };
  };
  const nav = useRef<HTMLElement>(null);
  const mode = pageMode(current, access);
  const management = navigationGroups(access);
  const groups = mode === "work" ? navigationGroups(access, mode) : management;
  const pageCount = groups.reduce((sum, group) => sum + group.pages.length, 0);
  // Async contributions can push a deep-linked item below the fixed sidebar.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      nav.current?.querySelector(".ant-menu-item-selected")?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [current, pageCount, preferences.sidebarHidden]);
  const open = preferences.openGroups.filter(key => groups.some(group => group.key === key));
  const items: MenuProps["items"] = groups.map(group => {
      if (group.key.startsWith("/")) return item(group.pages[0]);
      const key = group.key as NavigationGroup;
      const info = groupInfo(key, access);
      const active = group.pages.includes(current) && !open.includes(key);
      const runtime = group.pages.findIndex(page => page === "/runtime" || page === "/sandbox-resources");
      return { key, icon: navigationIcon(info.icon),
        label: <span className="sidebar-group-label"><span title={info.title}>{info.title}</span>
          {active && <span className="sidebar-current-dot" aria-label={t("console.containsTheCurrentPage")}/>}</span>,
        children: runtime < 0 ? group.pages.map(item) : [
          ...group.pages.slice(0, runtime).map(item),
          { type: "group" as const, label: t("console.runtimeResources"), children: group.pages.slice(runtime).map(item) },
        ] };
    });
  return <>
    {!mobile && <div className="sidebar-brand"><div className="sidebar-brand-row"><Brand/>
      <Button id="console-sidebar-collapse" className="sidebar-collapse" type="text" size="small" icon={<MenuFoldOutlined/>}
        aria-label={t("console.hideSidebar")} title={t("console.hideSidebar")} aria-controls="console-sidebar" aria-expanded={true} onClick={onToggle}/>
    </div><span>{t("console.enterpriseAgentPlatform")}</span></div>}
    {management.length ? <Segmented className="console-mode-switch" block value={mode} aria-label={t("console.switchBetweenWorkAndAdministration")}
      options={[{ value: "work", label: <span><ArrowUpOutlined/>{t("console.work")}</span> },
        { value: "manage", label: <span><SafetyOutlined/>{t("console.admin")}</span> }]} onChange={value => onMode(value as ConsoleMode)}/>
      : <div className="sidebar-work-label"><ArrowUpOutlined/>{t("common.workspace")}</div>}
    <nav ref={nav} className="sidebar-navigation" aria-label={mode === "work" ? t("console.workspaceNavigation") : t("console.adminNavigation")}>
      <Menu theme="dark" mode="inline" inlineIndent={18} items={items} selectedKeys={[current]} openKeys={open}
        onOpenChange={keys => onGroups([...preferences.openGroups.filter(key => key.startsWith("work:") !== (mode === "work")),
          ...keys as NavigationGroup[]])} onClick={({ key }) => onPage(key as Page)}/>
    </nav>
  </>;
}
