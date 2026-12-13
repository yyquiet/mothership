import { expect, test } from "bun:test";
import { theme } from "antd";
import { brandPalettes, colors, mothershipDarkTheme } from "../theme";

function rgb(color: string): number[] {
  if (!color.startsWith("#")) return color.match(/[\d.]+/g)!.map(Number);
  const value = color.length === 4 ? color.slice(1).split("").map(v => v + v).join("") : color.slice(1);
  return value.match(/../g)!.map(v => parseInt(v, 16));
}

function luminance(color: string, background?: string) {
  const values = rgb(color), base = background ? rgb(background) : [0, 0, 0], alpha = values[3] ?? 1;
  const channels = values.slice(0, 3).map((v, index) => {
    const channel = (v * alpha + base[index]! * (1 - alpha)) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(a: string, b: string, background?: string) {
  const values = [luminance(a), luminance(b, background)].sort((a, b) => b - a);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

test("brand roles preserve legibility for extreme primary colors across both palettes", () => {
  for (const primary of [colors.surface, colors.accent, colors.warning, colors.error, "#" + "0".repeat(6),
    ...["ff0000", "00ff00", "0000ff", "ffff00", "00ffff", "ff00ff"].map(value => "#" + value)]) {
    for (const palette of Object.values(brandPalettes({ name: "企业", primary }))) {
      for (const key of ["brand", "brand-hover", "brand-active"] as const)
        expect(contrast(palette[key], palette["on-brand"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.brand, palette.paper)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.accent, palette["forest-selected"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.ink, palette.surface)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("dark tooltip text stays readable after Ant Design derives its spotlight background", () => {
  const tokens = theme.getDesignToken({ ...mothershipDarkTheme, algorithm: theme.darkAlgorithm });
  expect(contrast(tokens.colorTextLightSolid, tokens.colorBgSpotlight)).toBeGreaterThanOrEqual(4.5);
});

test("dark danger buttons retain readable labels across resting, hover and active fills", () => {
  const tokens = theme.getDesignToken({ ...mothershipDarkTheme, algorithm: theme.darkAlgorithm });
  const button = mothershipDarkTheme.components!.Button!;
  const foreground = button.dangerColor ?? tokens.colorTextLightSolid;
  for (const fill of [button.colorError ?? tokens.colorError, button.colorErrorHover ?? tokens.colorErrorHover,
    button.colorErrorActive ?? tokens.colorErrorActive]) expect(contrast(foreground, fill)).toBeGreaterThanOrEqual(4.5);
});

test("dark switch thumbs stay distinguishable on checked, hover and unchecked tracks", () => {
  const tokens = theme.getDesignToken({ ...mothershipDarkTheme, algorithm: theme.darkAlgorithm });
  const control = mothershipDarkTheme.components!.Switch!;
  for (const fill of [control.colorPrimary ?? tokens.colorPrimary, control.colorPrimaryHover ?? tokens.colorPrimaryHover,
    tokens.colorTextQuaternary]) expect(contrast(control.handleBg!, fill, tokens.colorBgContainer)).toBeGreaterThanOrEqual(3);
});
