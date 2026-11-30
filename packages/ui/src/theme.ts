import type { ThemeConfig } from "antd";

/** The control plane's color values; CSS variables and Ant Design derive from this table. */
export const colors = {
  brand: "#274f42", "brand-hover": "#356653", "brand-active": "#1e4035",
  forest: "#173c31", "forest-raised": "#1d4236", "forest-selected": "#315846",
  accent: "#d7e9b5", paper: "#f8f9f5", surface: "#ffffff", subtle: "#edf1e6",
  ink: "#203b31", muted: "#687366", placeholder: "#727e74", border: "#d7ded4", divider: "#e4e9df",
  "on-forest": "#f2f5eb", "muted-on-forest": "#c1d3c8", "orbit-line": "#86a799", "orbit-dot": "#6a8d7f",
  success: "#3c7654", warning: "#a46b18", error: "#b7443c", info: "#476c61",
  "warning-bg": "#faf4e7", "error-bg": "#faeeee", "info-bg": "#edf3ef",
  field: "#ffffff", "on-brand": "#ffffff", "on-accent": "#173c31",
  "error-hover": "#c05249", "error-active": "#9d3933",
  "switch-track": "#274f42", "switch-track-hover": "#356653", "switch-thumb": "#ffffff",
} as const;
type Palette = Record<keyof typeof colors, string>;

/** Neutral charcoal surfaces keep the green navigation distinct in dark appearance. */
export const darkColors: Palette = {
  ...colors,
  brand: "#d7e9b5", "brand-hover": "#e3f0c9", "brand-active": "#bfd79a",
  paper: "#15191a", surface: "#1f2525", field: "#191f1f", subtle: "#293230",
  ink: "#e9efeb", muted: "#adb8b2", placeholder: "#93a19a", border: "#36413f", divider: "#2e3735",
  "on-brand": colors.forest,
  success: "#97c9a5", warning: "#e5bb75", error: "#ee9b92", info: "#9fc4b7",
  "warning-bg": "#393226", "error-bg": "#402c2c", "info-bg": "#243b30",
  "error-hover": "#f0ada4", "error-active": "#e9958a",
  "switch-track": "#315846", "switch-track-hover": "#3f6b56",
};
/** System font stack shared with browser extensions without loading UI components. */
export const fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

/** Global variables also reach Modal, Drawer, and Select portals mounted under body. */
export const themeVariables = `:root{--ms-font:${fontFamily};${Object.entries(colors).map(([name, value]) => `--ms-${name}:${value}`).join(";")}}`
  + `:root[data-ms-theme="dark"]{${Object.entries(darkColors).map(([name, value]) => `--ms-${name}:${value}`).join(";")}}`;

/** Derives both Ant Design palettes from the same semantic roles as global CSS. */
function createTheme(p: Palette, dark = false): ThemeConfig {
  return {
    token: {
      colorPrimary: p.brand, colorInfo: p.info, colorSuccess: p.success,
      colorWarning: p.warning, colorError: p.error,
      colorSuccessBg: p.subtle, colorSuccessBorder: p.border,
      colorWarningBg: p["warning-bg"], colorErrorBg: p["error-bg"], colorInfoBg: p["info-bg"],
      colorText: p.ink, colorTextSecondary: p.muted, colorTextPlaceholder: p.placeholder,
      colorTextDescription: p.muted, colorPrimaryHover: p["brand-hover"], colorPrimaryActive: p["brand-active"],
      colorBorder: p.border, colorBorderSecondary: p.divider,
      colorBgBase: p.surface, colorBgContainer: p.surface, colorBgElevated: p.surface, colorBgLayout: p.paper,
      colorFillAlter: p.paper, colorLink: p.brand, colorLinkHover: p["brand-hover"],
      fontFamily,
      fontSize: 14, borderRadius: 9, borderRadiusLG: 16, controlHeight: 38, controlHeightLG: 49, controlHeightSM: 30,
    },
    components: {
      Layout: { bodyBg: p.paper, headerBg: p.paper, siderBg: p.forest },
      Menu: {
        darkItemBg: p.forest, darkSubMenuItemBg: p.forest,
        darkItemColor: p["muted-on-forest"], darkItemSelectedBg: p["forest-selected"],
        darkItemSelectedColor: p.accent, darkItemHoverBg: p["forest-raised"],
        darkGroupTitleColor: p["muted-on-forest"], itemBorderRadius: 8, itemHeight: 44,
      },
      Button: { primaryShadow: "none", defaultShadow: "none", fontWeight: 500, primaryColor: p["on-brand"], dangerColor: p["on-brand"],
        colorPrimary: p.brand, colorPrimaryHover: p["brand-hover"], colorPrimaryActive: p["brand-active"],
        colorError: p.error, colorErrorHover: p["error-hover"], colorErrorActive: p["error-active"] },
      Checkbox: { colorWhite: p["on-brand"] },
      Radio: { colorWhite: p["on-brand"], buttonSolidCheckedColor: p["on-brand"] },
      Switch: { handleBg: p["switch-thumb"], colorPrimary: p["switch-track"], colorPrimaryHover: p["switch-track-hover"] },
      Input: { colorBgContainer: p.field },
      InputNumber: { colorBgContainer: p.field },
      Select: { selectorBg: p.field },
      DatePicker: { colorBgContainer: p.field },
      Table: { headerBg: dark ? p.field : p.paper, headerColor: p.muted, rowHoverBg: dark ? p.subtle : p.paper, cellPaddingBlock: 17 },
      Card: { borderRadiusLG: 16 },
      Modal: { borderRadiusLG: 16 },
      Drawer: { footerPaddingBlock: 16, footerPaddingInline: 24 },
      Tag: { defaultBg: p.subtle, defaultColor: p.ink },
      Typography: { titleMarginTop: 0, titleMarginBottom: 8 },
    },
  };
}

/** Shared light theme for authentication, administration, and member pages. */
export const mothershipTheme = createTheme(colors);
/** Shared dark token configuration; the UI provider supplies Ant Design's runtime algorithm. */
export const mothershipDarkTheme = createTheme(darkColors, true);
