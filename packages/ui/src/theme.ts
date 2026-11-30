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
} as const;
/** System font stack shared with browser extensions without loading UI components. */
export const fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

/** Global variables also reach Modal, Drawer, and Select portals mounted under body. */
export const themeVariables = `:root{--ms-font:${fontFamily};${Object.entries(colors).map(([name, value]) => `--ms-${name}:${value}`).join(";")}}`;

/** One Ant Design theme for authentication, administration, and member pages. */
export const mothershipTheme: ThemeConfig = {
  token: {
    colorPrimary: colors.brand, colorInfo: colors.info, colorSuccess: colors.success,
    colorWarning: colors.warning, colorError: colors.error,
    colorSuccessBg: colors.subtle, colorSuccessBorder: colors.border,
    colorWarningBg: colors["warning-bg"], colorErrorBg: colors["error-bg"], colorInfoBg: colors["info-bg"],
    colorText: colors.ink, colorTextSecondary: colors.muted, colorTextPlaceholder: colors.placeholder,
    colorTextDescription: colors.muted, colorPrimaryHover: colors["brand-hover"], colorPrimaryActive: colors["brand-active"],
    colorBorder: colors.border, colorBorderSecondary: colors.divider,
    colorBgBase: colors.surface, colorBgContainer: colors.surface, colorBgLayout: colors.paper,
    colorFillAlter: colors.paper, colorLink: colors.brand, colorLinkHover: colors["brand-hover"],
    fontFamily,
    fontSize: 14, borderRadius: 9, borderRadiusLG: 16, controlHeight: 38, controlHeightLG: 49, controlHeightSM: 30,
  },
  components: {
    Layout: { bodyBg: colors.paper, headerBg: colors.paper, siderBg: colors.forest },
    Menu: {
      darkItemBg: colors.forest, darkSubMenuItemBg: colors.forest,
      darkItemColor: colors["muted-on-forest"], darkItemSelectedBg: colors["forest-selected"],
      darkItemSelectedColor: colors.accent, darkItemHoverBg: colors["forest-raised"],
      darkGroupTitleColor: colors["muted-on-forest"], itemBorderRadius: 8, itemHeight: 44,
    },
    Button: { primaryShadow: "none", defaultShadow: "none", fontWeight: 500 },
    Table: { headerBg: colors.paper, headerColor: colors.muted, rowHoverBg: colors.paper, cellPaddingBlock: 17 },
    Card: { borderRadiusLG: 16 },
    Modal: { borderRadiusLG: 16 },
    Drawer: { footerPaddingBlock: 16, footerPaddingInline: 24 },
    Tag: { defaultBg: colors.subtle, defaultColor: colors.ink },
    Typography: { titleMarginTop: 0, titleMarginBottom: 8 },
  },
};
