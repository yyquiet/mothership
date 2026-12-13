import type { ThemeConfig } from "antd";
import type { Brand } from "./brand";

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

const presets = { forest: colors.brand, ocean: "#215d8e", plum: "#77426e" };

function channels(hex: string) {
  return [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
}

function mix(base: string, target: string, amount: number) {
  const to = channels(target);
  return "#" + channels(base).map((value, i) => Math.round(value + (to[i]! - value) * amount).toString(16).padStart(2, "0")).join("");
}

/** Bound relative luminance for white labels and links on pale surfaces, including bright custom colors. */
function readablePrimary(primary: string) {
  const weights = [0.2126, 0.7152, 0.0722];
  let color = primary;
  while (channels(color).reduce((sum, value, i) => {
    const v = value / 255;
    return sum + weights[i]! * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0) > 0.15) color = mix(color, "#000000", 0.08);
  return color;
}

/** Map one validated brand to the same semantic roles in the console and native workbench. */
export function brandPalettes(brand: Brand): { light: Palette; dark: Palette } {
  const primary = brand.primary ?? presets[brand.preset ?? "forest"];
  if (primary === colors.brand) return { light: colors, dark: darkColors };
  const base = readablePrimary(primary);
  const tint = (amount: number) => mix(base, colors.surface, amount);
  const shade = (amount: number) => mix(base, "#000000", amount);
  const navigation = {
    forest: shade(.4), "forest-raised": mix(shade(.4), colors.surface, .06),
    "forest-selected": mix(shade(.4), colors.surface, .15),
    accent: tint(.82), "on-accent": shade(.4), "on-forest": tint(.97), "muted-on-forest": tint(.8),
    "orbit-line": tint(.5), "orbit-dot": tint(.38), "switch-track": base, "switch-track-hover": tint(.08),
  };
  const light = {
    ...colors, ...navigation, brand: base, "brand-hover": readablePrimary(tint(.08)), "brand-active": shade(.15),
    ink: shade(.48), paper: tint(.96), subtle: tint(.92), border: tint(.79), divider: tint(.88),
    muted: "#60646b", placeholder: "#666b72", info: base, "info-bg": tint(.93),
  };
  const dark = {
    ...darkColors, ...navigation, brand: navigation.accent, "brand-hover": tint(.9), "brand-active": tint(.7),
    "on-brand": navigation.forest, ink: tint(.93), subtle: mix(darkColors.surface, base, .25),
    info: tint(.74), "info-bg": mix(darkColors.surface, base, .32),
  };
  return { light, dark };
}

function variables(light: Palette, dark: Palette) {
  const tokens = (p: Palette) => Object.entries(p).map(([name, value]) => `--ms-${name}:${value}`).join(";");
  return `:root{--ms-font:${fontFamily};${tokens(light)}}:root[data-ms-theme="dark"]{${tokens(dark)}}`;
}

/** Global variables also reach Modal, Drawer, and Select portals mounted under body. */
export const themeVariables = variables(colors, darkColors);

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

/** Keep Ant Design components and portal CSS on the same pair of palettes. */
export function themeForBrand(brand: Brand) {
  const { light, dark } = brandPalettes(brand);
  return { light: createTheme(light), dark: createTheme(dark, true), variables: variables(light, dark) };
}
