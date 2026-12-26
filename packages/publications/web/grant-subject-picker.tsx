import { Button, Checkbox, Input, Typography } from "antd";
import { SearchOutlined } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import { useState } from "react";

export type GrantOption = { value: string; label: string };

/** Match the displayed label or the stable subject ID, including grants absent from the directory. */
export function visibleGrantOptions(options: readonly GrantOption[], search: string) {
  const query = search.trim().toLocaleLowerCase();
  return options.filter(option => option.label.toLocaleLowerCase().includes(query) || option.value.toLocaleLowerCase().includes(query));
}

export function grantOptionChange(previous: boolean, selected: boolean): "retained" | "added" | "revoked" | undefined {
  return selected ? previous ? "retained" : "added" : previous ? "revoked" : undefined;
}

export function GrantSubjectPicker({ id, label, placeholder, options, value, previous, disabled, emptyText, onChange }: {
  id: string;
  label: string;
  placeholder: string;
  options: GrantOption[];
  value: string[];
  previous: readonly string[] | null;
  disabled: boolean;
  emptyText?: string;
  onChange: (next: string[]) => void;
}) {
  const t = useT();
  const [search, setSearch] = useState("");

  // An old grant may refer to a subject that is absent from the returned directory.
  // Keep both currently selected and previously granted absent IDs visible so an accidental uncheck stays reversible.
  const available = new Set(options.map(option => option.value));
  const preservedIds = [...new Set([...(Array.isArray(previous) ? previous : []), ...value])].filter(id => !available.has(id));
  const allOptions = [...options, ...preservedIds.map(id => ({ value: id, label: id }))];
  const selected = new Set(value);
  const visible = visibleGrantOptions(allOptions, search);
  const visibleIds = new Set(visible.map(option => option.value));
  const hiddenSelected = allOptions.filter(option => selected.has(option.value) && !visibleIds.has(option.value));
  return <div className="ms-grant-picker">
    <Input id={id} aria-label={label} type="search" placeholder={placeholder} allowClear={{ label: t("publications.clearGrantSearch") }} disabled={disabled}
      prefix={<SearchOutlined aria-hidden="true"/>} value={search} onChange={event => setSearch(event.target.value)}/>
    <div className="ms-grant-picker-summary">
      <span aria-live="polite">{t("publications.grantSelectedCount", { value: value.length })}</span>
      <Button type="link" size="small" disabled={disabled || !value.length} onClick={() => onChange([])}>{t("common.clearSelection")}</Button>
    </div>
    <div className="ms-grant-choices" role="group" aria-label={label}>
      {visible.map(option => {
        const checked = selected.has(option.value);
        const status = grantOptionChange(previous === null || previous.includes(option.value), checked);
        return <Checkbox className="ms-grant-choice" key={option.value} value={option.value} checked={checked} disabled={disabled}
          onChange={event => onChange(event.target.checked ? [...value, option.value] : value.filter(id => id !== option.value))}>
          <span className="ms-grant-choice-name">{option.label}</span>
          {status && <span className="ms-grant-choice-status" data-change={status}>{t(`publications.grantChoice_${status}`)}</span>}
        </Checkbox>;
      })}
      {!visible.length && <Typography.Text type="secondary" className="ms-grant-choice-empty">
        {allOptions.length ? t("publications.noMatchingGrantSubjects") : emptyText ?? t("publications.noEligibleGrantSubjects")}
      </Typography.Text>}
    </div>
    {!!hiddenSelected.length && <div className="ms-grant-hidden-selected">
      <Typography.Text type="secondary">{t("publications.selectedOutsideSearch")}</Typography.Text>
      <ul>{hiddenSelected.map(option => <li key={option.value}>{option.label}</li>)}</ul>
    </div>}
  </div>;
}
