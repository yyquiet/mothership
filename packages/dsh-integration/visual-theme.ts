import type { VisualTheme } from "@mothership/ui/theme";

export type DshWorkbenchVisualTheme = Pick<VisualTheme, "themeApiVersion" | "light" | "dark"> & {
  font: VisualTheme["metrics"]["font"];
  scene?: string;
};

const nativePaletteKeys: Record<keyof VisualTheme["light"], true> = {
  brand: true, "brand-hover": true, "brand-active": true,
  forest: true, "forest-raised": true, "forest-selected": true,
  accent: true, paper: true, surface: true, subtle: true,
  ink: true, muted: true, placeholder: true, border: true, divider: true,
  "on-forest": true, "muted-on-forest": true, "orbit-line": true, "orbit-dot": true,
  success: true, warning: true, error: true, info: true,
  "warning-bg": true, "error-bg": true, "info-bg": true,
  field: true, "on-brand": true, "on-accent": true,
  "error-hover": true, "error-active": true,
  "switch-track": true, "switch-track-hover": true, "switch-thumb": true, link: true,
};

function readNativePalette(value: unknown): DshWorkbenchVisualTheme["light"] | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const palette = {} as DshWorkbenchVisualTheme["light"];
  for (const key of Object.keys(nativePaletteKeys) as (keyof typeof nativePaletteKeys)[]) {
    const color = source[key];
    if (typeof color !== "string" || color.length !== 7 || !/^#[0-9a-f]{6}$/i.test(color)) return null;
    palette[key] = color;
  }
  return palette;
}

/** The SDK verifies the original asset; the projection also checks MIME, framing and size. */
function readNativeScene(value: unknown): string | undefined {
  const maxBytes = 1024 * 1024;
  const png = "data:image/png;base64,";
  const webp = "data:image/webp;base64,";
  if (typeof value !== "string" || value.length > png.length + 2 + Math.ceil(maxBytes / 3) * 4) return;
  const isPng = value.startsWith(png);
  if (!isPng && !value.startsWith(webp)) return;
  const payload = value.slice(isPng ? png.length : webp.length);
  if (!payload || payload.length % 4 || /[^A-Za-z0-9+/=]/.test(payload)) return;
  try {
    const bytes = atob(payload);
    if (bytes.length > maxBytes || btoa(bytes) !== payload) return;
    if (isPng) {
      if (bytes.length < 58 || !bytes.startsWith("\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR") ||
          !bytes.endsWith("\x00\x00\x00\x00IEND\xae\x42\x60\x82")) return;
      let data = false;
      for (let i = 33; i < bytes.length - 12;) {
        if (i + 12 > bytes.length - 12) return;
        const length = (bytes.charCodeAt(i) << 24 | bytes.charCodeAt(i + 1) << 16 |
          bytes.charCodeAt(i + 2) << 8 | bytes.charCodeAt(i + 3)) >>> 0;
        if (i + 12 + length > bytes.length - 12) return;
        if (length && bytes.slice(i + 4, i + 8) === "IDAT") data = true;
        i += 12 + length;
      }
      if (!data) return;
    } else {
      if (bytes.length < 20 || !bytes.startsWith("RIFF") ||
          !/^WEBP(?:VP8 |VP8L|VP8X)$/.test(bytes.slice(8, 16))) return;
      const length = (bytes.charCodeAt(4) | bytes.charCodeAt(5) << 8 |
        bytes.charCodeAt(6) << 16 | bytes.charCodeAt(7) << 24) >>> 0;
      if (length !== bytes.length - 8) return;
    }
    return value;
  } catch { return; }
}

/** Allow only native token palettes, a font preset and an optional decorative scene. */
export function readDshWorkbenchVisualTheme(value: unknown): DshWorkbenchVisualTheme | null {
  if (!value || typeof value !== "object") return null;
  const { themeApiVersion, light, dark, font, scene } = value as Record<string, unknown>;
  if (themeApiVersion !== 1 || font !== "system" && font !== "sans" && font !== "serif") return null;
  const lightPalette = readNativePalette(light);
  const darkPalette = readNativePalette(dark);
  if (!lightPalette || !darkPalette) return null;
  const image = readNativeScene(scene);
  return {
    themeApiVersion, light: lightPalette, dark: darkPalette, font,
    ...(image && { scene: image }),
  };
}
