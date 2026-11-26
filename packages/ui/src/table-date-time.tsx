const dateFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

/** Renders a table timestamp as two non-wrapping local-time lines; missing or invalid values use a dash. */
export function TableDateTime({ value }: { value?: string | null }) {
  const date = value ? new Date(value) : undefined;
  if (!date || !Number.isFinite(date.getTime())) return <>—</>;
  return <time className="ms-table-date-time" dateTime={date.toISOString()}>
    <span>{dateFormat.format(date)}</span>{" "}<span>{timeFormat.format(date)}</span>
  </time>;
}
