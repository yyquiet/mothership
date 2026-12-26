import { expect, test } from "bun:test";
import { theme } from "antd";
import { pack, unpack } from "@mothership/console-sdk";
import { antThemes } from "../provider";
import { colors, darkColors, forestForBrand, forestTheme, safeThemeImageUrl, themeForBrand, visualPalettes, type VisualTheme } from "../theme";

const brand = { name: "Example", preset: "plum" } as const;
const visualTheme: VisualTheme = {
  themeApiVersion: 1,
  light: { ...colors, brand: colors.info, link: colors.ink },
  dark: { ...darkColors, brand: darkColors.warning, link: darkColors.info },
  metrics: {
    font: "serif", fontSize: 16, headingSize: 32, controlHeight: 42, radius: 6,
    cardRadius: 12, selectionRadius: 4, spacing: 20,
  },
};

test("the visual contribution replaces both palettes without consulting the brand colors", () => {
  const palettes = visualPalettes(brand, visualTheme);
  expect(palettes.light).toBe(visualTheme.light);
  expect(palettes.dark).toBe(visualTheme.dark);
});

test("Forest and its deployment palettes pass the SDK package contract", () => {
  expect(forestForBrand({ name: "Mothership" })).toBe(forestTheme);
  expect(forestForBrand({ name: "Forest", preset: "forest" })).toBe(forestTheme);
  for (const contribution of [
    forestTheme,
    forestForBrand(brand),
    forestForBrand({ name: "Ocean", preset: "ocean" }),
    ...["ffffff", "000000", "ffff00", "00ff00", "ff0000", "0000ff", "00ffff", "ff00ff"]
      .map(rgb => forestForBrand({ name: "Custom", primary: "#" + rgb })),
  ]) {
    const { manifest } = unpack(pack({
      key: "test-forest", name: "Test Forest", version: "1.0.0", host: "^2.0.0",
      contributes: { theme: contribution },
    }));
    expect(manifest.theme).toEqual(contribution);
  }
});

test("the built-in theme uses Forest metrics and deployment colors in both appearances", () => {
  const builtIn = forestForBrand(brand);
  expect(builtIn.metrics).toBe(forestTheme.metrics);
  expect(builtIn.targets).toEqual({ login: true, workbench: true });
  expect(builtIn.light.brand).not.toBe(forestTheme.light.brand);
  expect(visualPalettes(brand)).toEqual({ light: builtIn.light, dark: builtIn.dark });

  const config = antThemes(brand);
  for (const mode of ["light", "dark"] as const) {
    const tokens = theme.getDesignToken(config[mode]);
    expect(tokens.colorPrimary).toBe(builtIn[mode].brand);
    expect(tokens.colorLink).toBe(builtIn[mode].link);
    expect(tokens.colorLinkHover).toBe(builtIn[mode].link);
    expect(tokens.fontSizeHeading2).toBe(28);
    expect(tokens.controlHeight).toBe(38);
    expect(tokens.borderRadius).toBe(9);
  }
  expect(config.variables).toContain("--ms-spacing:16px");
  expect(config.light.components?.Table?.cellPaddingBlock).toBe(11);
  expect(config.dark.components?.Drawer?.footerPaddingInline).toBe(16);
});

test("both Ant appearances and root CSS receive the authored colors and metrics", () => {
  const config = antThemes(brand, visualTheme);
  const light = theme.getDesignToken(config.light);
  const dark = theme.getDesignToken(config.dark);

  for (const [tokens, palette] of [[light, visualTheme.light], [dark, visualTheme.dark]] as const) {
    expect(tokens.colorPrimary).toBe(palette.brand);
    expect(tokens.colorLink).toBe(palette.link);
    expect(tokens.colorLinkActive).toBe(palette.link);
    expect(tokens.fontFamily).toContain("Georgia");
    expect(tokens.fontSize).toBe(16);
    expect(tokens.fontSizeHeading2).toBe(32);
    expect(tokens.controlHeight).toBe(42);
    expect(tokens.borderRadius).toBe(6);
  }

  expect(config.light.components?.Card?.borderRadiusLG).toBe(12);
  expect(config.dark.components?.Menu?.itemBorderRadius).toBe(4);
  expect(config.dark.components?.Drawer?.footerPaddingInline).toBe(20);
  expect(config.variables).toContain("--ms-card-radius:12px;--ms-selection-radius:4px;--ms-spacing:20px");
  expect(config.variables).toContain(`--ms-link:${visualTheme.light.link}}`);
  expect(config.variables).toContain(`--ms-link:${visualTheme.dark.link}}`);
  expect(config.variables).toContain(`:root[data-ms-theme="dark"]{--ms-brand:${visualTheme.dark.brand};`);
});

test("nested surfaces and filter gaps follow their owning metrics, including square themes", () => {
  for (const [cardRadius, inset, code] of [[16, 12, 8], [14, 10, 6], [5, 1, 0], [0, 0, 0]]) {
    const { variables } = antThemes(brand, { ...visualTheme, metrics: { ...visualTheme.metrics, cardRadius } });
    expect(variables).toContain(`--ms-inset-radius:${inset}px`);
    expect(variables).toContain(`--ms-code-radius:${code}px`);
    expect(variables).toContain("--ms-toolbar-gap:10px");
  }
  const oddSpacing = antThemes(brand, { ...visualTheme, metrics: { ...visualTheme.metrics, spacing: 15 } });
  expect(oddSpacing.variables).toContain("--ms-toolbar-gap:8px");
});

test("client-side theme sanitization rejects malformed colors, metrics, fonts, and non-data image URLs", () => {
  const malformed = {
    ...visualTheme,
    light: { ...visualTheme.light, brand: "red; } body { display: none" },
    dark: { ...visualTheme.dark, paper: "url(https://evil.invalid)" },
    metrics: { ...visualTheme.metrics, font: "cursive" as never, fontSize: Number.NaN, radius: 999 },
  };
  const { variables } = themeForBrand(brand, malformed);
  expect(variables).not.toContain("display: none");
  expect(variables).not.toContain("evil.invalid");
  expect(variables).not.toContain("NaN");
  expect(variables).toContain(`--ms-font-size:${forestTheme.metrics.fontSize}px`);
  expect(variables).toContain(`--ms-control-radius:${forestTheme.metrics.radius}px`);
  expect(safeThemeImageUrl("https://evil.invalid/a.png")).toBeUndefined();
  expect(safeThemeImageUrl('data:image/png;base64,AAAA"); background:red')).toBeUndefined();
  expect(safeThemeImageUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeUndefined();
  expect(safeThemeImageUrl("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
});
