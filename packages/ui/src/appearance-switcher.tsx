import { useT } from "./i18n";
import { DesktopOutlined, MoonOutlined, SunOutlined } from "@ant-design/icons";
import { Button, Dropdown } from "antd";
import { useAppearance } from "./provider";
import type { AppearancePreference } from "./appearance";

/** Selects automatic or pinned appearance without remounting the current page. */
export function AppearanceSwitcher() {
  const t = useT();
  const choices = [
    { key: "system", label: t("common.automaticSystem"), icon: <DesktopOutlined/> },
    { key: "dark", label: t("common.dark"), icon: <MoonOutlined/> },
    { key: "light", label: t("common.light"), icon: <SunOutlined/> },
  ];
  const labels = {
    system: t("common.automatic"),
    dark: t("common.dark"),
    light: t("common.light")
  };
  const { preference, resolved, setPreference } = useAppearance();
  return <Dropdown trigger={["click"]} placement="bottomRight" menu={{
    items: choices, selectable: true, selectedKeys: [preference],
    onClick: ({ key }) => setPreference(key as AppearancePreference),
  }}>
    <Button type="text" className="ms-appearance-switcher" aria-label={t("common.appearanceCurrently", { value: labels[preference], value2: labels[resolved] })}
      icon={preference === "system" ? <DesktopOutlined/> : preference === "dark" ? <MoonOutlined/> : <SunOutlined/>}>
      <span className="ms-appearance-label">{labels[preference]}</span>
    </Button>
  </Dropdown>;
}
