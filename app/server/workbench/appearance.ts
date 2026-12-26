import type { ThemeContribution } from "@mothership/console-sdk";
import { readDshWorkbenchTheme } from "@mothership/dsh-integration/contracts";
import { parseBrand, type Brand } from "@mothership/ui/brand";

export type WorkbenchAppearanceReader = (userId: string) => Promise<{
  brand: Brand | null;
  theme: (ThemeContribution & { themeKey?: string; digest?: string }) | null;
}>;

async function bounded<T>(read: () => Promise<T>, deadlineMs: number, fallback: T): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read).catch(() => fallback),
      new Promise<T>(resolve => { timeout = setTimeout(() => resolve(fallback), deadlineMs); }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

/** Called only after the gateway resolves the browser's original workbench handoff. */
export async function serveWorkbenchAppearance(query: URLSearchParams, userId: string, readers: {
  appearance?: () => Brand | null | Promise<Brand | null>;
  workbenchAppearance?: WorkbenchAppearanceReader;
}) {
  const versions = query.getAll("visualTheme");
  const capable = versions.length === 1 && versions[0] === "1";
  // Reserve the rest of the client's 1500 ms budget for transport and image decoding.
  const read = readers.workbenchAppearance;
  const result = await bounded(async () => capable && read ? read(userId) :
    { brand: await readers.appearance?.(), theme: null }, 500, null);
  const brand = parseBrand(result?.brand);
  if (!capable) return Response.json(brand);
  const theme = result?.theme;
  if (theme?.targets?.workbench === true) {
    const visualTheme = readDshWorkbenchTheme({
      themeApiVersion: theme.themeApiVersion,
      light: theme.light, dark: theme.dark, font: theme.metrics?.font, scene: theme.assets?.scene,
    });
    // Only the resolved extension identity travels alongside a valid projection.
    const themeKey = visualTheme ? theme.themeKey : undefined;
    const digest = visualTheme?.scene && themeKey && theme.digest && /^[a-f0-9]{64}$/.test(theme.digest)
      ? theme.digest : undefined;
    const known = query.getAll("digest");
    if (digest && known.length === 1 && known[0] === digest)
      return Response.json({ brand, visualTheme: null, themeKey, digest, unchanged: true });
    return Response.json({ brand, visualTheme, themeKey, digest });
  }
  return Response.json({ brand, visualTheme: null });
}
