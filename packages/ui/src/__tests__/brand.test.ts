import { expect, test } from "bun:test";
import { createBrandStore, defaultBrand, loadBrand, parseBrand, type Brand } from "../brand";
import { brandPalettes, colors, darkColors, themeForBrand, themeVariables } from "../theme";

const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("appearance only accepts public, bounded fields and PNG data", () => {
  const valid: Brand = { name: "企业平台", title: "企业控制台", preset: "ocean", logo, favicon: logo,
    loginHeading: "欢迎", loginCopy: "请登录", loginBackground: logo };
  expect(parseBrand(valid)).toEqual(valid);
  expect(parseBrand(defaultBrand)).toEqual(defaultBrand);
  for (const value of [null, {}, [], { ...valid, credentials: {} }, { name: "   " }, { name: "a\nb" },
    { name: "a".repeat(65) }, { ...valid, primary: colors.brand }, { ...valid, preset: "constructor" },
    { name: "ACME", primary: "url(external)" }, { name: "ACME", primary: colors.brand + ";}" },
    { ...valid, logo: "https://example.org/logo.png" }, { ...valid, logo: "data:image/svg+xml,<svg/>" },
    { ...valid, favicon: "data:image/png;base64," + btoa("<svg/>") }, { ...valid, loginBackground: logo + '")' },
    { ...valid, logo: logo.slice(0, 38) + "A".repeat(90000) }]) expect(parseBrand(value)).toBeNull();
});

test("an unavailable, malformed or stalled appearance never blocks login", async () => {
  expect(await loadBrand(async () => ({ name: "示例" }))).toEqual({ name: "示例" });
  expect(await loadBrand(async () => null)).toBe(defaultBrand);
  expect(await loadBrand(async () => { throw Error("offline"); })).toBe(defaultBrand);
  let signal: AbortSignal | undefined;
  expect(await loadBrand(s => { signal = s; return new Promise(() => {}); }, 10)).toBe(defaultBrand);
  expect(signal!.aborted).toBe(true);
});

test("a late response cannot restore an inactive brand", async () => {
  const stale = Promise.withResolvers<unknown>();
  let read = () => stale.promise;
  const store = createBrandStore(() => read());
  const pending = store.refresh();
  read = async () => null;
  await store.refresh();
  stale.resolve({ name: "旧品牌" });
  await pending;
  expect(store.getSnapshot()).toBe(defaultBrand);
});

test("the console CSS and Ant Design theme use matching light and dark colors", () => {
  expect(brandPalettes(defaultBrand)).toEqual({ light: colors, dark: darkColors });
  expect(themeForBrand(defaultBrand).variables).toBe(themeVariables);
  const brand = { name: "企业", primary: colors.info };
  const { light, dark } = brandPalettes(brand);
  expect(light.brand).toBe(brand.primary);
  expect(light.forest).not.toBe(colors.forest);
  expect(dark.brand).not.toBe(light.brand);
  const theme = themeForBrand(brand);
  for (const [mode, palette] of [["light", light], ["dark", dark]] as const) {
    expect(theme[mode].token?.colorPrimary).toBe(palette.brand);
    expect(theme.variables).toContain("--ms-brand:" + palette.brand);
  }
});
