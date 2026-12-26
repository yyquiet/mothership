import { useT } from "@mothership/ui/i18n";
import { useEffect, useRef } from "react";
import { Button, Menu, Segmented, type MenuProps } from "antd";
import { Brand, ThemeEmblem, ApartmentOutlined, TeamOutlined, CloudServerOutlined, ApiOutlined, ReadOutlined, LinkOutlined,
  RobotOutlined, ArrowUpOutlined, UserOutlined, SafetyOutlined, FolderOutlined, MenuFoldOutlined,
  LineChartOutlined, FileTextOutlined, AppstoreOutlined, BlockOutlined, SettingOutlined } from "@mothership/ui";
import { pageInfo, type BasePage, type ConsoleAccess, type ConsoleMode, type NavigationSection, type Page } from "./console-navigation";
import { navigationEmblems } from "./navigation-emblems";

const icons = { TeamOutlined, ApartmentOutlined, CloudServerOutlined, ApiOutlined, ReadOutlined, LinkOutlined,
  RobotOutlined, FolderOutlined, ArrowUpOutlined, UserOutlined, LineChartOutlined, FileTextOutlined,
  AppstoreOutlined, BlockOutlined, SettingOutlined, SafetyOutlined };

/** 侧栏和快捷操作共用宿主的图标白名单。 */
export function navigationIcon(name?: string) {
  const Icon = name && Object.hasOwn(icons, name) ? icons[name as keyof typeof icons] : FolderOutlined;
  return <Icon/>;
}

type SidebarProps = {
  access: ConsoleAccess; current: Page; mode: ConsoleMode; sections: NavigationSection[];
  admin: boolean; sidebarHidden: boolean; mobile?: boolean;
  onPage: (page: Page) => void; onMode: (mode: ConsoleMode) => void; onToggle: () => void;
};

/** Desktop and mobile use the same permitted sections as the header breadcrumb. */
export function ConsoleSidebar({ access, current, mode, sections, admin, sidebarHidden, mobile = false, onPage, onMode, onToggle }: SidebarProps) {
  const t = useT();
  const nav = useRef<HTMLElement>(null);
  const item = (page: Page) => {
    const info = pageInfo(page, access);
    const emblem = navigationEmblems[page as BasePage];
    const icon = navigationIcon(info.icon);
    return { key: page, label: <span title={info.label}>{info.label}</span>,
      "aria-current": page === current ? "page" as const : undefined,
      icon: <span className="sidebar-icon" aria-hidden="true">{emblem ? <ThemeEmblem kind={emblem} fallback={icon}/> : icon}</span> };
  };
  const pageCount = sections.reduce((sum, group) => sum + group.pages.length, 0);
  // Async contributions can push a deep-linked item below the fixed sidebar.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      nav.current?.querySelector(".ant-menu-item-selected")?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [current, pageCount, sidebarHidden]);
  const items = sections.flatMap<NonNullable<MenuProps["items"]>[number]>(group => group.title ? [{
    key: group.key, type: "group", label: group.title, children: group.pages.map(item),
  }] : group.pages.map(item));
  return <>
    {!mobile && <div className="sidebar-brand"><Brand/>
      <Button id="console-sidebar-collapse" className="sidebar-collapse" type="text" size="small" icon={<MenuFoldOutlined/>}
        aria-label={t("console.hideSidebar")} title={t("console.hideSidebar")} aria-controls="console-sidebar" aria-expanded={true} onClick={onToggle}/>
    </div>}
    <nav ref={nav} className="sidebar-navigation" aria-label={mode === "work" ? t("console.workspaceNavigation") : t("console.adminNavigation")}>
      <Menu theme="dark" mode="inline" inlineIndent={12} items={items} selectedKeys={[current]} onClick={({ key }) => onPage(key as Page)}/>
    </nav>
    {admin && <div className="sidebar-mode-footer">
      <Segmented className="console-mode-switch" block value={mode} aria-label={t("console.switchBetweenWorkAndAdministration")}
        options={[{ value: "work", label: <span><ArrowUpOutlined/>{t("console.work")}</span> },
          { value: "manage", label: <span><SafetyOutlined/>{t("console.admin")}</span> }]} onChange={value => onMode(value as ConsoleMode)}/>
    </div>}
  </>;
}
