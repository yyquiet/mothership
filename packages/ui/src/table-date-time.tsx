import { useLanguage } from "./i18n";

const dateFormat = (language: string) => new Intl.DateTimeFormat(language, { year: "numeric", month: "numeric", day: "numeric" });
const timeFormat = (language: string) => new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

/** Renders a table timestamp as two non-wrapping local-time lines; missing or invalid values use a dash. */
export function TableDateTime({ value }: { value?: string | null }) {
  const { code } = useLanguage();
  const date = value ? new Date(value) : undefined;
  if (!date || !Number.isFinite(date.getTime())) return <>—</>;
  return <time className="ms-table-date-time" dateTime={date.toISOString()}>
    <span>{dateFormat(code).format(date)}</span>{" "}<span>{timeFormat(code).format(date)}</span>
  </time>;
}
