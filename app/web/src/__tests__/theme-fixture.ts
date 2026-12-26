import { unpack, verifyThemeAssets } from "@mothership/console-sdk";
import { illustrated as sample, standard as base } from "../design/themes";

// External maintainers can exercise the same scenarios with their actual ZIPs, without installing them.
async function load(path: string | undefined, fallback: typeof sample | typeof base) {
  if (!path) return fallback;
  const { manifest } = unpack(await Bun.file(path).bytes());
  if (!manifest.theme) throw new Error("Expected a theme ZIP");
  await verifyThemeAssets(manifest.theme);
  return manifest.theme;
}
// Only opt the built-in fixture into the workbench. External ZIPs keep their declared targets.
const sampleTheme = { ...sample, targets: { login: true, workbench: true } };
export const illustrated = await load(process.env.ILLUSTRATED_THEME_ZIP, sampleTheme);
export const standard = await load(process.env.STANDARD_THEME_ZIP, base);
