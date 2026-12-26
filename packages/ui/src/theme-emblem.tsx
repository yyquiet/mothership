import type { ReactNode } from "react";
import type { ThemeEmblemKind } from "@mothership/console-sdk";
import { useVisualTheme } from "./provider";
import { safeThemeImageUrl } from "./theme";

export type Emblem = Exclude<ThemeEmblemKind, "brand">;

/** Only validated inline PNG/WebP masks can override a host glyph. */
function ThemeMask({ kind, className, fallback }: {
  kind: ThemeEmblemKind; className: string; fallback: ReactNode;
}) {
  const source = safeThemeImageUrl(useVisualTheme()?.assets?.[`${kind}Emblem`]);
  if (!source) return fallback;
  return <span className={className} aria-hidden="true">
    <span className="ms-icon-mask" style={{ maskImage: `url("${source}")` }}/>
  </span>;
}

export function ThemeBrandMark({ fallback }: { fallback: ReactNode }) {
  return <ThemeMask className="ms-brand-image" kind="brand" fallback={fallback}/>;
}

export function ThemeEmblem({ kind, fallback = null }: { kind: Emblem; fallback?: ReactNode }) {
  return <ThemeMask className="ms-emblem" kind={kind} fallback={fallback}/>;
}
