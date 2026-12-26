import { brandPalettes } from "./theme";

/** Shared vector strokes for the wordmark and browser icon. */
export const brandMarkPaths = ["M5 24V8l11 11L27 8v16", "M11 24v-8m10 8v-8"] as const;

/** Public appearance only. Images are bounded PNG data URLs, never executable or remote assets. */
export type Brand = {
  name: string;
  title?: string;
  logo?: string;
  favicon?: string;
  preset?: "forest" | "ocean" | "plum";
  primary?: string;
  loginHeading?: string;
  loginCopy?: string;
  loginBackground?: string;
};

/** Bundled fallback available before authentication or extension startup. */
export const defaultBrand: Brand = Object.freeze({ name: "Mothership" });

/** A missing browser icon inherits the logo or the platform glyph in the selected palette. */
export function brandIcon(brand: Brand) {
  const image = brand.favicon ?? brand.logo;
  if (image) return image;
  const { light } = brandPalettes(brand);
  return "data:image/svg+xml," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">`
    + `<rect width="32" height="32" rx="7" fill="${light.forest}"/>`
    + `<g fill="none" stroke="${light.accent}" stroke-width="3" stroke-linejoin="round">`
    + brandMarkPaths.map(path => `<path d="${path}"/>`).join("") + "</g></svg>",
  );
}

/** Default browser icon when no extension contributes a brand. */
export const brandIconUrl = brandIcon(defaultBrand);

const textLimits = { name: 64, title: 96, loginHeading: 96, loginCopy: 240 };
const pngPrefix = "data:image/png;base64,";

/** Bound both download size and decoded dimensions before handing bytes to the browser. */
function isPng(url: string, background: boolean): boolean {
  const bytes = (background ? 512 : 64) * 1024;
  const size = background ? 4096 : 1024;
  if (!url.startsWith(pngPrefix) || url.length > pngPrefix.length + 4 * Math.ceil(bytes / 3)) return false;
  const body = url.slice(pngPrefix.length);
  if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(body) || body.length % 4) return false;
  const png = atob(body);
  if (png.length < 57 || png.length > bytes || !png.startsWith("\x89PNG\r\n\x1a\n\0\0\0\rIHDR") ||
      !png.endsWith("\0\0\0\0IEND\xaeB\x60\x82")) return false;
  const dimensions = new DataView(Uint8Array.from(png.slice(16, 24), value => value.charCodeAt(0)).buffer);
  return [dimensions.getUint32(0), dimensions.getUint32(4)].every(n => n > 0 && n <= size);
}

/** Reject the whole contribution on unknown fields or invalid values instead of leaking package config. */
export function parseBrand(value: unknown): Brand | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "name")) return null;
  const brand: Record<string, string> = {};
  for (const [key, field] of Object.entries(value)) {
    if (typeof field !== "string") return null;
    if (Object.hasOwn(textLimits, key)) {
      // oxlint-disable-next-line no-control-regex -- 品牌文案不允许控制字符。
      if (!field.trim() || field.length > textLimits[key as keyof typeof textLimits] || /[\x00-\x1f\x7f]/.test(field)) return null;
    } else if (key === "preset") {
      if (!["forest", "ocean", "plum"].includes(field)) return null;
    } else if (key === "primary") {
      if (!/^#[\da-f]{6}$/i.test(field)) return null;
    } else if (key === "logo" || key === "favicon" || key === "loginBackground") {
      if (!isPng(field, key === "loginBackground")) return null;
    } else return null;
    brand[key] = field;
  }
  return !brand.name || (brand.preset && brand.primary) ? null : brand as Brand;
}

/** Login and native DSH must remain usable even if the endpoint or an image decoder stalls. */
export async function loadBrand(read: (signal: AbortSignal) => Promise<unknown>, timeoutMs = 1500): Promise<Brand> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), timeoutMs);
  async function resolveBrand() {
    const brand = parseBrand(await read(controller.signal));
    if (!brand) return defaultBrand;
    await Promise.all([brand.logo, brand.favicon, brand.loginBackground].map(async src => {
      if (!src) return;
      const image = new Image();
      image.src = src;
      await image.decode();
    }));
    return brand;
  }
  try {
    return await Promise.race([resolveBrand(), new Promise<Brand>(resolve => {
      controller.signal.addEventListener("abort", () => resolve(defaultBrand), { once: true });
    })]);
  } catch {
    return defaultBrand;
  } finally {
    clearTimeout(deadline);
  }
}

/** Re-read the deployed brand without remounting forms. Only the latest refresh may publish. */
export function createBrandStore(read: (signal: AbortSignal) => Promise<unknown>) {
  let current: Brand | undefined;
  let revision = 0;
  const listeners = new Set<() => void>();
  const onFocus = () => {
    // An early focus event must not restart the login deadline.
    if (current) void refresh();
  };
  async function refresh() {
    const pending = ++revision;
    const next = await loadBrand(read);
    const previous = current;
    if (pending !== revision || previous && Object.keys(previous).length === Object.keys(next).length &&
        Object.entries(next).every(([key, value]) => previous[key as keyof Brand] === value)) return;
    current = next;
    for (const listener of listeners) listener();
  }
  return {
    getSnapshot: () => current ?? defaultBrand,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    start({ onVisible = false } = {}) {
      let pending: ReturnType<typeof setTimeout> | undefined;
      const resume = () => {
        if (!onVisible) return onFocus();
        // A visibility event and focus often arrive together. Keep the final refresh
        // even if an earlier request finished before the user returned again.
        clearTimeout(pending);
        if (document.visibilityState !== "hidden") pending = setTimeout(onFocus, 50);
      };
      if (onVisible) document.addEventListener("visibilitychange", resume);
      window.addEventListener("focus", resume);
      window.addEventListener("mothership:appearance-change", refresh);
      void refresh();
      return () => {
        revision++;
        clearTimeout(pending);
        if (onVisible) document.removeEventListener("visibilitychange", resume);
        window.removeEventListener("focus", resume);
        window.removeEventListener("mothership:appearance-change", refresh);
      };
    },
  };
}
