import { createInstance } from "i18next";
import { useSyncExternalStore } from "react";
import english from "./en-US.json";

export type Language = "zh-CN" | "en-US";
const languageKey = "opensandbox-cluster-language";

export function browserLanguage(value: string | null, languages: readonly string[]): Language {
  if (value === "zh-CN" || value === "en-US") return value;
  const first = languages.find((lang) => /^(zh|en)(-|$)/i.test(lang));
  return first?.toLowerCase().startsWith("en") ? "en-US" : "zh-CN";
}
function detect(value: string | null) {
  return browserLanguage(
    value,
    typeof window === "undefined" ? [] : (window.navigator.languages ?? [window.navigator.language]),
  );
}
function initial() {
  try {
    return detect(window.localStorage.getItem(languageKey));
  } catch {
    return detect(null);
  }
}
const instance = createInstance();
void instance.init({
  lng: initial(),
  fallbackLng: "zh-CN",
  initAsync: false,
  keySeparator: false,
  nsSeparator: false,
  resources: { "zh-CN": { translation: {} }, "en-US": { translation: english } },
  interpolation: { escapeValue: false },
});
export const language = () => instance.language as Language;
function subscribe(listener: () => void) {
  instance.on("languageChanged", listener);
  return () => {
    instance.off("languageChanged", listener);
  };
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, language, language);
}
function apply(next: Language) {
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (language() !== next) void instance.changeLanguage(next);
}
if (typeof window !== "undefined") {
  apply(language());
  window.addEventListener("storage", (event) => {
    if (event.key === languageKey || event.key === null) apply(detect(event.newValue));
  });
}
export function setLanguage(next: Language) {
  apply(next);
  try {
    window.localStorage.setItem(languageKey, next);
  } catch {
    /* Keep the in-memory choice. */
  }
}
/** Standalone console strings; independent of the main application's locale bootstrap. */
export function t(message: string, values?: Record<string, string | number>) {
  return instance.t(message, { defaultValue: message, ...values });
}

/** Protocol values remain untouched in requests, filters, select values and JSON details. */
const stateLabels: Record<string, [string, string]> = {
  active: ["已启用", "Active"],
  disabled: ["已停用", "Disabled"],
  draining: ["停止分配", "Draining"],
  healthy: ["健康", "Healthy"],
  unhealthy: ["不健康", "Unhealthy"],
  unknown: ["未知", "Unknown"],
  creating: ["创建中", "Creating"],
  uncertain: ["结果待确认", "Unconfirmed"],
  releasing: ["回收中", "Releasing"],
  released: ["已释放", "Released"],
  expired: ["已到期", "Expired"],
  failed: ["失败", "Failed"],
  Running: ["运行中", "Running"],
  Paused: ["已暂停", "Paused"],
  Pending: ["等待中", "Pending"],
  Failed: ["失败", "Failed"],
  Terminated: ["已终止", "Terminated"],
  Stopping: ["停止中", "Stopping"],
  Stopped: ["已停止", "Stopped"],
};
export function stateLabel(value: string) {
  return Object.hasOwn(stateLabels, value) ? stateLabels[value][language() === "en-US" ? 1 : 0] : value;
}
