import { describe, expect, test } from "bun:test";
import { colors, darkColors } from "@mothership/ui/theme";
import { readDshWorkbenchTheme, type DshWorkbenchTheme } from "../contracts";

const scene = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFZkAAAAASUVORK5CYII=";
const theme: DshWorkbenchTheme = { themeApiVersion: 1, light: colors, dark: darkColors, font: "serif" };

describe("native appearance projection", () => {
  test("copies only allowlisted palette and font data plus a bounded raster scene", () => {
    expect(readDshWorkbenchTheme({
      ...theme, scene, assets: { model: scene }, light: { ...theme.light, css: "width:0" },
    })).toEqual({ ...theme, scene });
  });

  test("rejects unsupported versions, fonts and non-color tokens", () => {
    expect(readDshWorkbenchTheme({ ...theme, themeApiVersion: 2 })).toBeNull();
    expect(readDshWorkbenchTheme({ ...theme, font: "serif;display:none" })).toBeNull();
    expect(readDshWorkbenchTheme({ ...theme, light: { ...theme.light, link: "#123456\n" } })).toBeNull();
    expect(readDshWorkbenchTheme({ ...theme, dark: { ...theme.dark, ink: "var(--override)" } })).toBeNull();
  });

  test("drops remote, SVG, mislabeled, malformed and oversized scenes", () => {
    for (const bad of ["https://example.invalid/scene.png", "data:image/svg+xml;base64,AAAA",
      scene.replace("png", "webp"), "data:image/png;base64,AAAA", "data:image/png;base64," + "AAAA".repeat(350_000)]) {
      expect(readDshWorkbenchTheme({ ...theme, scene: bad })).toEqual(theme);
    }
  });
});
