import { DatePicker, type DatePickerProps } from "antd";
import dayjs from "dayjs";
import { useT } from "./i18n";

type CalendarInputProps = Pick<DatePickerProps, "id" | "status" | "disabled"> & {
  value?: string;
  onChange?: (value: string) => void;
  min?: string;
  max?: string;
  withTime?: boolean;
};

/** Local calendar values stay YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss regardless of the display language. */
export function CalendarInput({ value, onChange, min, max, withTime = false, ...props }: CalendarInputProps) {
  const t = useT();
  const display = t("common.dateFormat") + (withTime ? " HH:mm:ss" : "");
  const iso = withTime ? "YYYY-MM-DD[T]HH:mm:ss" : "YYYY-MM-DD";
  return <DatePicker {...props} className="ms-full-width" classNames={{ popup: { root: "ms-calendar-popup" } }}
    value={value ? dayjs(value) : null} minDate={min ? dayjs(min) : undefined} maxDate={max ? dayjs(max) : undefined}
    showTime={withTime} needConfirm={false} format={[display, iso]}
    // Enter accepts the typed date without submitting the surrounding form.
    onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
    onChange={date => onChange?.(date ? date.format(iso) : "")}/>;
}
