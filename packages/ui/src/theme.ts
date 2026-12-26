import type { ThemeContribution } from "@mothership/console-sdk";
import type { ThemeConfig } from "antd";
import type { Brand } from "./brand";

/** Use the SDK declaration without bringing its server-side validators into the browser. */
export type VisualTheme = ThemeContribution;

const light = {
  brand: "#274f42", "brand-hover": "#356653", "brand-active": "#1e4035",
  forest: "#173c31", "forest-raised": "#1d4236", "forest-selected": "#315846",
  accent: "#d7e9b5", paper: "#f8f9f5", surface: "#ffffff", subtle: "#edf1e6",
  ink: "#203b31", muted: "#687366", placeholder: "#687366", border: "#d7ded4", divider: "#e4e9df",
  "on-forest": "#f2f5eb", "muted-on-forest": "#c1d3c8", "orbit-line": "#86a799", "orbit-dot": "#6a8d7f",
  success: "#3c7654", warning: "#a46b18", error: "#b7443c", info: "#476c61",
  "warning-bg": "#faf4e7", "error-bg": "#faeeee", "info-bg": "#edf3ef",
  field: "#ffffff", "on-brand": "#ffffff", "on-accent": "#173c31",
  "error-hover": "#c05249", "error-active": "#9d3933",
  "switch-track": "#274f42", "switch-track-hover": "#356653", "switch-thumb": "#ffffff",
  link: "#274f42",
} as const;

const dark = {
  ...light,
  brand: "#d7e9b5", "brand-hover": "#e3f0c9", "brand-active": "#bfd79a",
  paper: "#15191a", surface: "#1f2525", field: "#191f1f", subtle: "#293230",
  ink: "#e9efeb", muted: "#adb8b2", placeholder: "#93a19a", border: "#36413f", divider: "#2e3735",
  "on-brand": "#173c31",
  success: "#97c9a5", warning: "#e5bb75", error: "#ee9b92", info: "#9fc4b7",
  "warning-bg": "#393226", "error-bg": "#402c2c", "info-bg": "#243b30",
  "error-hover": "#f0ada4", "error-active": "#e9958a",
  "switch-track": "#315846", "switch-track-hover": "#3f6b56",
  link: "#d7e9b5",
} as const;

export const forestTheme: VisualTheme = {
  themeApiVersion: 1,
  light,
  dark,
  metrics: {
    font: "system",
    fontSize: 14,
    headingSize: 28,
    controlHeight: 38,
    radius: 9,
    cardRadius: 16,
    selectionRadius: 8,
    spacing: 16,
  },
  targets: { login: true, workbench: true },
};

export const colors = forestTheme.light;
export const darkColors = forestTheme.dark;
type Palette = VisualTheme["light"];

/** System font stack shared with browser extensions without loading UI components. */
export const fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

const visualFonts = {
  system: fontFamily,
  sans: 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif',
  serif: 'Georgia, "Songti SC", SimSun, serif',
};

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
export function forestForBrand(brand: Brand): VisualTheme {
  const primary = brand.primary ?? presets[brand.preset ?? "forest"];
  if (primary === colors.brand) return forestTheme;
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
    ...colors, ...navigation, brand: base, link: base, "brand-hover": readablePrimary(tint(.08)), "brand-active": shade(.15),
    ink: shade(.48), paper: tint(.96), subtle: tint(.92), border: tint(.79), divider: tint(.88),
    muted: "#60646b", placeholder: "#666b72", info: base, "info-bg": tint(.93),
  };
  const dark = {
    ...darkColors, ...navigation, brand: navigation.accent, link: navigation.accent, "brand-hover": tint(.9), "brand-active": tint(.7),
    // The same foreground labels primary and danger buttons. Keep it readable on the darker danger fills.
    "on-brand": shade(.48), ink: tint(.93), subtle: mix(darkColors.surface, base, .25),
    info: tint(.74), "info-bg": mix(darkColors.surface, base, .32),
  };
  return { ...forestTheme, light, dark };
}

const hexColorPattern = /^#[\da-f]{6}$/i;
const themeImageUrlPattern = /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Client-side defense-in-depth before passing theme asset URLs into CSS maskImage or <img>. */
export function safeThemeImageUrl(value: unknown): string | undefined {
  return typeof value === "string" && themeImageUrlPattern.test(value) ? value : undefined;
}

function sanitizePalette(input: Partial<Palette> | undefined, fallback: Palette): Palette {
  if (!input || typeof input !== "object") return fallback;
  let clean = true;
  for (const name of paletteKeys) {
    const color = input[name];
    if (typeof color !== "string" || !hexColorPattern.test(color)) {
      clean = false;
      break;
    }
  }
  if (clean) return input as Palette;
  const result = { ...fallback };
  for (const name of paletteKeys) {
    const color = input[name];
    if (typeof color === "string" && hexColorPattern.test(color)) result[name] = color;
  }
  return result;
}

function safeMetric(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function sanitizeMetrics(input: Partial<Metrics> | undefined): Metrics {
  const base = forestTheme.metrics;
  if (!input || typeof input !== "object") return base;
  return {
    font: typeof input.font === "string" && Object.hasOwn(visualFonts, input.font) ? input.font : base.font,
    fontSize: safeMetric(input.fontSize, 12, 20, base.fontSize),
    headingSize: safeMetric(input.headingSize, 20, 40, base.headingSize),
    controlHeight: safeMetric(input.controlHeight, 30, 56, base.controlHeight),
    radius: safeMetric(input.radius, 0, 24, base.radius),
    cardRadius: safeMetric(input.cardRadius, 0, 24, base.cardRadius),
    selectionRadius: safeMetric(input.selectionRadius, 0, 24, base.selectionRadius),
    spacing: safeMetric(input.spacing, 8, 32, base.spacing),
  };
}

/** Resolve complete palettes without blending an extension's colors with the brand preset. */
export function visualPalettes(brand: Brand, visualTheme = forestForBrand(brand)): { light: Palette; dark: Palette } {
  const fallback = forestForBrand(brand);
  return {
    light: sanitizePalette(visualTheme?.light, fallback.light),
    dark: sanitizePalette(visualTheme?.dark, fallback.dark),
  };
}

export function brandPalettes(brand: Brand) {
  return visualPalettes(brand);
}

type Metrics = VisualTheme["metrics"];
const paletteKeys = Object.keys(colors) as (keyof Palette)[];

function variables(light: Palette, dark: Palette, metrics: Metrics) {
  const tokens = (p: Palette) => paletteKeys.map(name => `--ms-${name}:${p[name]}`).join(";");
  // Illustrated headings and engineering cards retain the theme's dark palette in both modes.
  const geometry = [
    ...(["paper", "surface", "ink", "muted", "brand", "on-brand", "brand-hover", "orbit-line", "success", "warning", "error"] as const)
      .map(key => `--ms-scene-${key}:${dark[key]}`),
    `--ms-font:${visualFonts[metrics.font]}`,
    `--ms-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`,
    `--ms-font-size:${metrics.fontSize}px`,
    `--ms-heading-size:${metrics.headingSize}px`,
    `--ms-control-height:${metrics.controlHeight}px`,
    `--ms-control-radius:${metrics.radius}px`,
    `--ms-card-radius:${metrics.cardRadius}px`,
    `--ms-selection-radius:${metrics.selectionRadius}px`,
    `--ms-spacing:${metrics.spacing}px`,
    // Nested panels and code blocks step inward without rounding a square theme.
    `--ms-inset-radius:${Math.max(0, metrics.cardRadius - 4)}px`,
    `--ms-code-radius:${Math.max(0, metrics.cardRadius - 8)}px`,
    `--ms-toolbar-gap:${Math.round(metrics.spacing / 2)}px`,
  ].join(";");
  return `:root{${geometry};${tokens(light)}}:root[data-ms-theme="dark"]{${tokens(dark)}}`;
}

/** Global variables also reach Modal, Drawer, and Select portals mounted under body. */
export const themeVariables = variables(colors, darkColors, forestTheme.metrics);

/** Derives both Ant Design palettes from the same semantic roles as global CSS. */
function createTheme(p: Palette, dark: boolean, metrics: Metrics): ThemeConfig {
  const controlHeight = metrics.controlHeight;
  const cardRadius = metrics.cardRadius;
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
      colorFillAlter: p.paper, colorLink: p.link, colorLinkHover: p.link,
      fontFamily: visualFonts[metrics.font],
      fontSize: metrics.fontSize, borderRadius: metrics.radius, borderRadiusLG: cardRadius,
      controlHeight, controlHeightLG: controlHeight + 11, controlHeightSM: Math.max(1, controlHeight - 8),
      fontSizeHeading2: metrics.headingSize, colorLinkActive: p.link, colorPrimaryBorder: p.link,
    },
    components: {
      Layout: { bodyBg: p.paper, headerBg: p.paper, siderBg: p.forest },
      Menu: {
        darkItemBg: p.forest, darkSubMenuItemBg: p.forest,
        darkItemColor: p["muted-on-forest"], darkItemSelectedBg: p["forest-selected"],
        darkItemSelectedColor: p.accent, darkItemHoverBg: p["forest-raised"],
        darkGroupTitleColor: p["muted-on-forest"], itemBorderRadius: metrics.selectionRadius, itemHeight: controlHeight + 6,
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
      Table: { headerBg: dark ? p.field : p.paper, headerColor: p.muted, rowHoverBg: dark ? p.subtle : p.paper,
        cellPaddingBlock: Math.round(metrics.spacing * 0.7) },
      Card: { borderRadiusLG: cardRadius },
      Modal: { borderRadiusLG: cardRadius },
      Drawer: { footerPaddingBlock: Math.round(metrics.spacing * 2 / 3), footerPaddingInline: metrics.spacing },
      Tag: { defaultBg: p.subtle, defaultColor: p.ink },
      Typography: { titleMarginTop: 0, titleMarginBottom: 8 },
    },
  };
}

/** Shared light theme for authentication, administration, and member pages. */
export const mothershipTheme = createTheme(colors, false, forestTheme.metrics);
/** Shared dark token configuration; the UI provider supplies Ant Design's runtime algorithm. */
export const mothershipDarkTheme = createTheme(darkColors, true, forestTheme.metrics);

/** Keep Ant Design components and portal CSS on the same pair of palettes. */
export function themeForBrand(brand: Brand, visualTheme = forestForBrand(brand)) {
  const { light, dark } = visualPalettes(brand, visualTheme);
  const metrics = sanitizeMetrics(visualTheme?.metrics);
  return { light: createTheme(light, false, metrics), dark: createTheme(dark, true, metrics), variables: variables(light, dark, metrics) };
}
