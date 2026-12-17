import { createInstance } from "i18next";
import zhCN from "antd/locale/zh_CN";
import enUS from "antd/locale/en_US";
// Ant Design reads weekday and month names from Day.js using its own picker locale.
import "dayjs/locale/zh-cn";
import chinese from "./locales/zh-CN";
import english from "./locales/en-US";

export const defaultLanguage = "zh-CN";
type Catalog = typeof chinese;
type LanguagePack = {
  code: string;
  name: string;
  locale: typeof zhCN;
  messages: { [M in keyof Catalog]?: Record<string, string> };
};

export const languages: LanguagePack[] = [
  { code: defaultLanguage, name: "简体中文", locale: zhCN, messages: chinese },
  { code: "en-US", name: "English", locale: enUS, messages: english },
];

export type MessageKey = {
  [M in keyof Catalog]: `${M}.${keyof Catalog[M] & string}`
}[keyof Catalog];

/** Registered language packs may be partial. The default catalog supplies missing strings. */
export function createTranslations(packs = languages, initial: string = defaultLanguage) {
  const instance = createInstance();
  void instance.init({
    resources: Object.fromEntries(packs.map(pack => [pack.code, { translation: pack.messages }])),
    lng: initial, fallbackLng: defaultLanguage, load: "currentOnly", initAsync: false,
    returnEmptyString: false, interpolation: { escapeValue: false, skipOnVariables: true },
  });
  return instance;
}

export function resolveLanguage(saved: string | null, preferences: readonly string[], packs = languages) {
  if (saved && packs.some(pack => pack.code === saved)) return saved;
  for (const preferred of preferences) {
    const tag = preferred.toLowerCase().replaceAll("_", "-");
    const match = packs.find(pack => pack.code.toLowerCase() === tag)
      ?? packs.find(pack => pack.code.toLowerCase().split("-")[0] === tag.split("-")[0]);
    if (match) return match.code;
  }
  return defaultLanguage;
}

export const translations = createTranslations();
export const currentLanguage = () => translations.language;

/** For non-React formatters and event handlers. Components subscribe through useT. */
export function translate(key: MessageKey, values?: Record<string, unknown>): string {
  return translations.t(key, values ?? {});
}

/** Used for existing unversioned server hints while the API still returns a shared code. */
export function defaultText(key: MessageKey) {
  return translations.t(key, { lng: defaultLanguage });
}
