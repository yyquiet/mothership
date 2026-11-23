import { Typography } from "antd";
import type { ReactNode } from "react";

/** Mothership's decorative brand glyph; the enclosing wordmark provides its accessible name. */
export function BrandMark() {
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M5 24V8l11 11L27 8v16" stroke="currentColor" strokeWidth="3" strokeLinejoin="round"/>
    <path d="M11 24v-8m10 8v-8" stroke="currentColor" strokeWidth="3"/>
  </svg>;
}

/** Shared wordmark for the login, sidebar, invitation, and member entry. */
export function Brand() {
  return <span className="ms-brand"><span className="ms-brand-mark"><BrandMark/></span><span>mothership</span></span>;
}

/** Consistent heading, supporting description, and optional actions for a feature page. */
export function PageHeader({ title, description, extra }: { title: string; description?: string; extra?: ReactNode }) {
  return <header className="ms-page-heading"><div><Typography.Title level={2}>{title}</Typography.Title>
    {description && <Typography.Paragraph type="secondary">{description}</Typography.Paragraph>}</div>{extra}</header>;
}
