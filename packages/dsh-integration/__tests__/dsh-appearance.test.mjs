import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { discardManagedOverlay as discardManaged, prepareManagedOverlay } from "../image/managed-overlay.mjs";
import { nativeAppearance, tokens } from "../image/appearance/palette.mjs";
import { brandPalettes } from "@mothership/ui/theme";

test("workbench tokens and shared CSS track both brand palettes", () => {
  const brand = { name: "测试", preset: "plum" };
  const { light, dark } = brandPalettes(brand);
  const mapping = nativeAppearance(brand);
  expect(mapping.tokens["--dsw-alias-brand-primary"]).toEqual({ light: light.brand, dark: dark.brand });
  expect(mapping.css).toContain(`--ms-brand:light-dark(${light.brand},${dark.brand})`);
  expect(mapping.css).not.toContain(brand.name);
});

test("managed workbench uses the authored foreground even when the panel has a different color", () => {
  const palettes = brandPalettes({ name: "Test" });
  const light = { ...palettes.light, "on-brand": palettes.light.ink, link: palettes.light.info };
  const mapped = nativeAppearance({ name: "Test" }, { ...palettes, light, font: "system" });
  expect(mapped.tokens["--dsw-alias-label-on-color"].light).toBe(light["on-brand"]);
  expect(mapped.tokens["--dsw-alias-brand-text"].light).toBe(light.link);
});

test("panorama is sized to the native column and stays outside the composer layout", () => {
  const { css } = nativeAppearance({ name: "Test" });
  const sceneRule = css.match(/\.ms-dsh-theme-scene\s*\{([^}]*)\}/)?.[1];
  expect(sceneRule).toContain("position: absolute;");
  expect(sceneRule).toContain("z-index: -1;");
  expect(sceneRule).toContain("inline-size: 100%;");
  expect(sceneRule).toMatch(/max-block-size:[^;]*dvh/);
  expect(sceneRule).toContain("pointer-events: none;");
  expect(css).toContain(".ms-dsh-theme-scene[hidden] { display: none; }");
});

const prepareManaged = (origin, credential, consoleUrl, appearance = true) =>
  prepareManagedOverlay({ origin, credential, consoleUrl, appearance });

/** Relative luminance for the opaque shared palette, independent of theme mapping. */
function luminance(hex) {
  const values = hex.slice(1).match(/../g).map(value => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
}

test.each(["light", "dark"])("body and primary-action text remain readable in %s mode", mode => {
  for (const [background, foreground] of [
    ["--dsw-alias-bg-base", "--dsw-alias-label-primary"],
    ["--dsw-alias-button-primary-fill", "--dsw-alias-label-primary-foreground"],
    ["--dsw-alias-button-primary-hover", "--dsw-alias-label-primary-foreground"],
    ["--dsw-alias-button-info-fill", "--dsw-alias-label-on-color"],
    ["--dsw-alias-button-info-hover", "--dsw-alias-label-on-color"],
  ]) {
    const values = [luminance(tokens[background][mode]), luminance(tokens[foreground][mode])].sort((a, b) => b - a);
    expect((values[0] + 0.05) / (values[1] + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});

test("dark content uses neutral layers distinct from the green navigation", () => {
  const canvas = luminance(tokens["--dsw-alias-bg-base"].dark);
  const navigation = luminance(tokens["--dsw-specific-sidebar-fill"].dark);
  expect((navigation + 0.05) / (canvas + 0.05)).toBeGreaterThan(1.3);
  for (const name of ["--dsw-alias-card-fill", "--dsw-alias-settings-card-fill", "--dsw-specific-menu", "--dsw-specific-input-major"]) {
    const value = tokens[name].dark;
    expect(luminance(value)).toBeGreaterThan(canvas);
    const channels = value.slice(1).match(/../g).map(v => parseInt(v, 16));
    expect(Math.max(...channels) - Math.min(...channels)).toBeLessThan(20);
    expect((luminance(tokens["--dsw-alias-label-primary"].dark) + 0.05) / (luminance(value) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});

test("a workspace without enterprise resources still loads appearance without waiting for sync", async () => {
  const runtime = await prepareManaged(undefined, undefined, "https://console.example.test/workbench");
  try {
    expect(runtime).not.toBeNull();
    expect(runtime.status).toBeUndefined();
    const patch = JSON.parse(await readFile(runtime.overlay, "utf8"));
    expect(patch[0].insert).toEqual([{
      id: "mothership-appearance", name: "/opt/mothership/appearance/host.mjs",
    }, {
      id: "mothership-workbench", name: "/opt/mothership/workbench/host.mjs",
      config: { consoleUrl: "https://console.example.test" },
    }]);
  } finally { if (runtime) await discardManaged(runtime.root); }
});

test("appearance and enterprise sync coexist without serializing runtime credentials", async () => {
  const runtime = await prepareManaged("https://runtime.example.test", "private-runtime-token", "https://console.example.test");
  try {
    const text = await readFile(runtime.overlay, "utf8");
    const rows = JSON.parse(text)[0].insert;
    expect(rows.map(row => row.id)).toEqual(["mothership-appearance", "mothership-workbench", "mothership-managed-resources", "mothership-resource-viewer", "mothership-plugin-market", "mothership-app-export"]);
    expect(rows[3]).toEqual({ id: "mothership-resource-viewer", name: "/opt/mothership/resources/host.mjs" });
    expect(rows[4]).toEqual({ id: "mothership-plugin-market", name: "/opt/mothership/plugins/host.mjs" });
    expect(rows[1].config).toEqual({ consoleUrl: "https://console.example.test" });
    expect(runtime.status).toBe(runtime.root + "/status.json");
    expect(text).not.toContain("private-runtime-token");
    expect(text).not.toContain("runtime.example.test");
  } finally { await discardManaged(runtime.root); }
});

test.each(["javascript:alert(1)", "https://user:secret@console.example.test", "invalid"])("invalid public return links fail before boot (%s)", async value => {
  await expect(prepareManaged(undefined, undefined, value)).rejects.toThrow("console");
});

test("incomplete enterprise credentials remain an error", async () => {
  await expect(prepareManaged("https://runtime.example.test", undefined)).rejects.toThrow("Incomplete");
});

test("appearance rollback leaves enterprise resource synchronization enabled", async () => {
  const runtime = await prepareManaged("https://runtime.example.test", "private-runtime-token", "stale-invalid-console-url", false);
  try {
    const rows = JSON.parse(await readFile(runtime.overlay, "utf8"))[0].insert;
    expect(rows.map(row => row.id)).toEqual(["mothership-managed-resources", "mothership-resource-viewer", "mothership-plugin-market", "mothership-app-export"]);
    expect(runtime.status).toBe(runtime.root + "/status.json");
  } finally { await discardManaged(runtime.root); }
});
