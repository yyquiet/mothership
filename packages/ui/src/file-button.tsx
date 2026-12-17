import { Button } from "antd";
import { useRef } from "react";

/** Keep the native file dialog, with a console-localized trigger and caller-owned selection. */
export function FileButton({ id, label, accept, multiple, disabled, onSelect }: {
  id: string; label: string; accept: string; multiple?: boolean; disabled?: boolean; onSelect: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <Button disabled={disabled} onClick={() => input.current?.click()}>{label}</Button>
    <input id={id} ref={input} hidden type="file" accept={accept} multiple={multiple} disabled={disabled}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        if (files.length) onSelect(files);
      }}/>
  </>;
}
