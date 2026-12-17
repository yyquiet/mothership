import { createElement, useState } from "react";
import { errorMessage } from "./errors";
import { useTranslation } from "react-i18next";
import { currentLanguage, languages, resolveLanguage, translations, translate, type MessageKey } from "./registry";

export { currentLanguage, defaultText, languages, translate, type MessageKey } from "./registry";
export { errorMessage };
export { MessageError, failureMessage, type PublicFailure } from "./errors";

/** Re-render callers on language changes, including components mounted in portals. */
export function useT(): typeof translate {
  useTranslation(undefined, { i18n: translations });
  return translate;
}

const storageKey = "mothership:language";

const languageListeners = new Set<() => void>();

/** Notify connected workbenches of explicit choices and same-origin storage changes. */
export function subscribeLanguage(listener: () => void) {
  languageListeners.add(listener);
  return () => { languageListeners.delete(listener); };
}

function applyLanguage(code: string, explicit = false) {
  if (typeof document !== "undefined") document.documentElement.lang = code;
  const changed = currentLanguage() !== code;
  if (changed) void translations.changeLanguage(code);
  if (changed || explicit) for (const listener of languageListeners) listener();
}

/** Only explicit choices are persisted. Automatic detection follows the browser on each visit. */
export function selectLanguage(code: string) {
  if (!languages.some(item => item.code === code)) return;
  try { if (typeof window !== "undefined") window.localStorage.setItem(storageKey, code); } catch { /* Keep this tab usable in private mode. */ }
  applyLanguage(code, true);
}

/** Start before rendering the console so login and invitation routes share one preference. */
export function startLanguageSync() {
  function refresh() {
    let saved = null;
    try { saved = window.localStorage.getItem(storageKey); } catch { /* Browser preferences still work. */ }
    applyLanguage(resolveLanguage(saved, navigator.languages?.length ? navigator.languages : [navigator.language ?? ""]));
  }
  function onStorage(event: StorageEvent) {
    if (event.key === storageKey || event.key === null) refresh();
  }
  refresh();
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function useLanguage() {
  const { i18n } = useTranslation(undefined, { i18n: translations });
  return languages.find(item => item.code === i18n.language) ?? languages[0];
}

/** Ant Design retains validation messages, so subscribe inside the stored node. */
function Message({ id, values }: { id: MessageKey; values?: Record<string, unknown> }) {
  const t = useT();
  return t(id, values);
}

export function translatedText(id: MessageKey, values?: Record<string, unknown>) {
  return createElement(Message, { id, values });
}

/** Keep existing errors in sync without rerunning validation or changing touched fields. */
export function requiredTextRules(max?: number) {
  const required = { required: true, whitespace: true, message: translatedText("common.required") };
  return max === undefined ? [required] : [required, { max, message: translatedText("common.maxLength", { max }) }];
}

/** Keep the cause of a persistent notice until render, including across tabs. */
export function useIssue() {
  const t = useT();
  const [issue, setIssue] = useState<MessageKey | Error>();
  return [typeof issue === "string" ? t(issue) : errorMessage(issue), setIssue] as const;
}
