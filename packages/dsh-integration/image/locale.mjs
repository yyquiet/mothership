import zh from "./locales/zh.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };

// Each native client entry is built into an independent ModuleLoader bundle.
let active;
export function installLocale(ctx, namespace) {
  if (!ctx.locale) return;
  ctx.effect(() => {
    const locale = ctx.locale;
    const unregister = locale.register(namespace, { zh, en });
    const value = { locale, translate: locale.bind(namespace) };
    active = value;
    return () => {
      if (active === value) active = undefined;
      unregister();
    };
  });
}

export function msg(key, params) {
  if (active) return active.translate(key, params);
  // Standalone renderers without a DSH host use the original default language.
  return zh[key].replace(/\{(\w+)\}/g, (raw, name) => params?.[name] ?? raw);
}

export function displayLocale() {
  return active?.locale.getSnapshot().active ?? "zh-CN";
}

export function subscribeLocale(listener) {
  return active?.locale.subscribe(listener) ?? (() => {});
}

/** Intl objects are relatively expensive in tables, so reuse them until the language changes. */
export function formatter(Type, options) {
  let previous, current;
  return () => {
    const code = displayLocale();
    if (code !== previous) {
      current = new Type(code, options);
      previous = code;
    }
    return current;
  };
}
