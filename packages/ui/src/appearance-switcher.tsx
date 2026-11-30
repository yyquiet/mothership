import { DesktopOutlined, MoonOutlined, SunOutlined } from "@ant-design/icons";
import { Button, Dropdown } from "antd";
import { useAppearance } from "./provider";
import type { AppearancePreference } from "./appearance";

const choices = [
  { key: "system", label: "自动（跟随系统）", icon: <DesktopOutlined/> },
  { key: "dark", label: "深色", icon: <MoonOutlined/> },
  { key: "light", label: "浅色", icon: <SunOutlined/> },
];
const labels = { system: "自动", dark: "深色", light: "浅色" };

/** Selects automatic or pinned appearance without remounting the current page. */
export function AppearanceSwitcher() {
  const { preference, resolved, setPreference } = useAppearance();
  return <Dropdown trigger={["click"]} placement="bottomRight" menu={{
    items: choices, selectable: true, selectedKeys: [preference],
    onClick: ({ key }) => setPreference(key as AppearancePreference),
  }}>
    <Button type="text" className="ms-appearance-switcher" aria-label={`外观：${labels[preference]}，当前${labels[resolved]}`}
      icon={preference === "system" ? <DesktopOutlined/> : preference === "dark" ? <MoonOutlined/> : <SunOutlined/>}>
      <span className="ms-appearance-label">{labels[preference]}</span>
    </Button>
  </Dropdown>;
}
