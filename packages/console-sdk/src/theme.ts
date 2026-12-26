import { z } from "zod";
import { ContractError } from "./schema";
import { themeImagePixels, validThemeImage } from "./theme-image";

const paletteKeys = [
  "brand", "brand-hover", "brand-active", "forest", "forest-raised", "forest-selected",
  "accent", "paper", "surface", "subtle", "ink", "muted", "placeholder", "border", "divider",
  "on-forest", "muted-on-forest", "orbit-line", "orbit-dot", "success", "warning", "error", "info",
  "warning-bg", "error-bg", "info-bg", "field", "on-brand", "on-accent", "error-hover", "error-active",
  "switch-track", "switch-track-hover", "switch-thumb", "link",
] as const;
const emblemKeys = ["brand", "organization", "model", "skill", "mcp", "agent", "user", "module", "workspace", "usage"] as const;
export type ThemeEmblemKind = typeof emblemKeys[number];
const assetKeys = [
  "scene", "model", "agent", "skill", "mcp", "organization", "user", "workspace",
  ...emblemKeys.map(key => `${key}Emblem` as const),
] as const;
const maxAssetBytes = 1024 * 1024;
const prefixes = { png: "data:image/png;base64,", webp: "data:image/webp;base64," } as const;
const hex = z.string().length(7).regex(/^#[\da-f]{6}$/i);

function luminance(color: string) {
  return [0.2126, 0.7152, 0.0722].reduce((total, weight, i) => {
    const channel = Number.parseInt(color.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return total + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  }, 0);
}

const palette = z.strictObject(
  Object.fromEntries(paletteKeys.map(key => [key, hex])) as Record<typeof paletteKeys[number], typeof hex>,
).superRefine((colors, ctx) => {
  for (const [foreground, background] of [
    ["ink", "paper"], ["ink", "surface"], ["muted", "surface"], ["link", "surface"], ["link", "paper"],
    ["ink", "field"], ["ink", "subtle"], ["ink", "warning-bg"], ["ink", "error-bg"], ["ink", "info-bg"],
    ["muted", "field"], ["muted", "paper"], ["placeholder", "field"], ["placeholder", "surface"],
    ["on-forest", "forest-raised"], ["muted-on-forest", "forest-raised"],
    ["on-brand", "error-hover"], ["on-brand", "error-active"],
    ["on-brand", "brand"], ["on-brand", "brand-hover"], ["on-brand", "brand-active"], ["on-brand", "error"],
    ["on-forest", "forest"], ["muted-on-forest", "forest"], ["on-accent", "accent"], ["accent", "forest-selected"],
  ] as const) {
    const a = luminance(colors[foreground]);
    const b = luminance(colors[background]);
    if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5)
      ctx.addIssue({ code: "custom", path: [foreground], message: `Contrast against ${background} must be at least 4.5:1` });
  }
});

const asset = z.string().max(prefixes.webp.length + 4 * Math.ceil(maxAssetBytes / 3)).optional();
const assetSchema = z.strictObject(
  Object.fromEntries(assetKeys.map(key => [key, asset])) as Record<typeof assetKeys[number], typeof asset>,
);
const assets = (full: boolean) => assetSchema.superRefine((images, ctx) => {
  const encoded: { key: string; format: keyof typeof prefixes; base64: string; size: number }[] = [];
  let total = 0, pixels = 0;
  for (const [key, url] of Object.entries(images)) {
    if (url === undefined) continue;
    const format = url.startsWith(prefixes.png) ? "png" : url.startsWith(prefixes.webp) ? "webp" : undefined;
    const base64 = format ? url.slice(prefixes[format].length) : "";
    if (!format || !base64.length || base64.length % 4) {
      ctx.addIssue({ code: "custom", path: [key], message: "Expected a PNG or WebP base64 data URL" });
      return;
    }
    const size = base64.length / 4 * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
    const area = themeImagePixels(Buffer.from(base64.slice(0, 40), "base64"), format);
    if (!area || (pixels += area) > 16 * 1024 * 1024) {
      ctx.addIssue({ code: "custom", path: [key], message: "Invalid image dimensions or theme exceeds 16 megapixels" });
      return;
    }
    total += size;
    encoded.push({ key, format, base64, size });
  }
  if (total > maxAssetBytes) {
    ctx.addIssue({ code: "custom", message: "Theme images exceed 1 MiB of decoded data" });
    return;
  }
  // Stored manifests passed the complete check at upload. Listing history never inflates pixels.
  if (!full) return;
  for (const { key, format, base64, size } of encoded) {
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length !== size || bytes.toString("base64") !== base64 || !validThemeImage(bytes, format))
      ctx.addIssue({ code: "custom", path: [key], message: "Invalid or unsupported theme image" });
  }
});

const radius = z.number().min(0).max(24);
export const themeContribution = z.strictObject({
  themeApiVersion: z.literal(1),
  light: palette,
  dark: palette,
  metrics: z.strictObject({
    font: z.enum(["system", "sans", "serif"]),
    fontSize: z.number().min(12).max(20),
    headingSize: z.number().min(20).max(40),
    controlHeight: z.number().min(30).max(56),
    radius,
    cardRadius: radius,
    selectionRadius: radius,
    spacing: z.number().min(8).max(32),
  }),
  assets: assets(true).optional(),
  targets: z.strictObject({ login: z.boolean().optional(), workbench: z.boolean().optional() }).optional(),
});

export const historicalTheme = themeContribution.extend({ assets: assets(false).optional() });

/** A static, versioned visual contribution; no executable entry or business declarations. */
export type ThemeContribution = z.infer<typeof themeContribution>;

/** Decode sequentially after structural and pixel-budget checks; never trust a valid frame header alone. */
export async function verifyThemeAssets(theme?: ThemeContribution) {
  for (const [key, url] of Object.entries(theme?.assets ?? {})) {
    if (!url) continue;
    try {
      const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
      await new Bun.Image(bytes).resize(1, 1).png().bytes();
    } catch {
      throw new ContractError(`theme.assets.${key}`, "Invalid theme image data.");
    }
  }
}

export const themeMetadataKeys = ["key", "name", "version", "host", "author", "description", "changelog"] as const;
