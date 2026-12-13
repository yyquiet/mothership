import { Typography } from "antd";
import type { ReactNode } from "react";
import { brandMarkPaths } from "./brand";
import { useBrand } from "./provider";

/** Mothership's decorative brand glyph; the enclosing wordmark provides its accessible name. */
export function BrandMark() {
  const { logo } = useBrand();
  if (logo) return <img src={logo} alt="" className="ms-brand-image"/>;
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    {brandMarkPaths.map(path => <path key={path} d={path} stroke="currentColor" strokeWidth="3" strokeLinejoin="round"/>)}
  </svg>;
}

/** Shared wordmark for the login, sidebar, invitation, and member entry. */
export function Brand() {
  const { name } = useBrand();
  return <span className="ms-brand" title={name}>
    <span className="ms-brand-mark"><BrandMark/></span><span className="ms-brand-name">{name}</span>
  </span>;
}

/** Consistent heading, supporting description, and optional actions for a feature page. */
export function PageHeader({ title, description, extra }: { title: string; description?: string; extra?: ReactNode }) {
  return <header className="ms-page-heading"><div><Typography.Title level={2}>{title}</Typography.Title>
    {description && <Typography.Paragraph type="secondary">{description}</Typography.Paragraph>}</div>{extra}</header>;
}
