import { Typography } from "antd";
import type { ReactNode } from "react";
import { ThemeBrandMark } from "./theme-emblem";
import { brandMarkPaths } from "./brand";
import { useBrand } from "./provider";
import { SceneIllustration, type ResourceKind } from "./resource-browser";

/** Mothership's decorative brand glyph; the enclosing wordmark provides its accessible name. */
export function BrandMark() {
  const { logo } = useBrand();
  if (logo) return <img src={logo} alt="" className="ms-brand-image"/>;
  return <ThemeBrandMark fallback={<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    {brandMarkPaths.map(path => <path key={path} d={path} stroke="currentColor" strokeWidth="3" strokeLinejoin="round"/>)}
  </svg>}/>;
}

/** Shared wordmark for the login, sidebar, invitation, and member entry. */
export function Brand() {
  const { name } = useBrand();
  return <span className="ms-brand" title={name}>
    <span className="ms-brand-mark"><BrandMark/></span><span className="ms-brand-name">{name}</span>
  </span>;
}

/** Consistent heading, supporting description, and optional actions for a feature page. */
export function PageHeader({ title, description, extra, resourceType }: {
  title: string; description?: string; extra?: ReactNode; resourceType?: ResourceKind;
}) {
  // The shell overlays this heading even when the optional panorama is absent.
  return <header className="ms-page-heading ms-page-heading-illustrated" data-resource={resourceType}>
    <div><Typography.Title level={2}>{title}</Typography.Title>
      {description && <Typography.Paragraph type="secondary">{description}</Typography.Paragraph>}</div>
    {extra}
    <SceneIllustration/>
  </header>;
}
