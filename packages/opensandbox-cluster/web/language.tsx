import { setLanguage, t, useLanguage } from "./i18n";

/** Keep a switch inside modal focus traps as well as on the page. */
export function LanguageSwitch() {
  const current = useLanguage();
  return (
    <select
      className="w-fit rounded-md border bg-white px-2 py-1 text-sm"
      aria-label={t("语言")}
      value={current}
      onChange={(event) => setLanguage(event.currentTarget.value === "en-US" ? "en-US" : "zh-CN")}
    >
      <option lang="zh-CN" value="zh-CN">
        简体中文
      </option>
      <option lang="en-US" value="en-US">
        English
      </option>
    </select>
  );
}
