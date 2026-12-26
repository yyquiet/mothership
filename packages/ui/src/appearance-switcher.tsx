import { useT } from "./i18n";
import { DesktopOutlined, MoonOutlined, SunOutlined } from "@ant-design/icons";
import { Button, Dropdown } from "antd";
import { useAppearance } from "./provider";
import type { AppearancePreference } from "./appearance";

/** Selects automatic or pinned appearance without remounting the current page. */
export function AppearanceSwitcher({ themes, selected, preferenceUnavailable, onSelect, saving }: {
  themes?: readonly { key: string; name: string }[];
  selected?: string | null;
  preferenceUnavailable?: boolean;
  onSelect?: (key: string | null) => void;
  saving?: boolean;
} = {}) {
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
  const icon = resolved === "dark" ? <SunOutlined/> : <MoonOutlined/>;
  const showThemes = (!!themes?.length || preferenceUnavailable) && !!onSelect;
  return <Dropdown trigger={["click"]} placement="bottomRight" styles={{ menu: { maxHeight: "75dvh", overflowY: "auto" } }} menu={{
    items: showThemes ? [...choices, { type: "divider" }, {
      type: "group", label: t("common.visualTheme"), children: [
        { key: "theme:", label: t("common.followPlatform"), disabled: saving },
        ...(preferenceUnavailable ? [{ key: "unavailable", label: t("common.themePreferenceUnavailable"), disabled: true }] : []),
        ...(themes ?? []).map(({ key, name }) => ({ key: `theme:${key}`, disabled: saving,
          label: <span className="ms-theme-option" title={name}>{name}</span> })),
      ],
    }] : choices,
    selectable: true, selectedKeys: showThemes ? [preference, preferenceUnavailable ? "unavailable" : `theme:${selected ?? ""}`] : [preference],
    onClick: ({ key }) => {
      if (key.startsWith("theme:")) onSelect?.(key.slice(6) || null);
      else if (key === "system" || key === "dark" || key === "light") setPreference(key as AppearancePreference);
    },
  }}>
    <Button type="text" className="ms-appearance-switcher" aria-label={t("common.appearanceCurrently", { value: labels[preference], value2: labels[resolved] })}
      icon={icon}>
      <span className="ms-appearance-label">{labels[preference]}</span>
    </Button>
  </Dropdown>;
}
