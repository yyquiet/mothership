import { ConfigProvider, theme, type ConfigProviderProps } from "antd";
import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { mothershipDarkTheme, mothershipTheme, themeVariables } from "./theme";
import { PageLeaveProvider } from "./page-leave-guard";
import { createAppearanceStore, type AppearancePreference, type AppearanceSnapshot } from "./appearance";
import "./styles.css";

const themes = { light: mothershipTheme, dark: { ...mothershipDarkTheme, algorithm: theme.darkAlgorithm } };
const AppearanceContext = createContext<(AppearanceSnapshot & { setPreference: (next: AppearancePreference) => void }) | null>(null);

/** Reads the global appearance policy and its current resolved palette. */
export function useAppearance() {
  const value = useContext(AppearanceContext);
  if (!value) throw new Error("Appearance controls require ThemeProvider");
  return value;
}

/** Installs the shared theme once at the application root, including overlay portals. */
export function ThemeProvider({ children, locale }: { children: ReactNode; locale?: ConfigProviderProps["locale"] }) {
  const [store] = useState(() => {
    let storage: Storage | undefined;
    try { storage = window.localStorage; } catch { /* The in-memory policy still works. */ }
    return createAppearanceStore({ storage, media: matchMedia("(prefers-color-scheme: dark)"), events: window });
  });
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useLayoutEffect(() => {
    document.documentElement.dataset.msTheme = snapshot.resolved;
    document.documentElement.style.colorScheme = snapshot.resolved;
  }, [snapshot.resolved]);
  const value = useMemo(() => ({ ...snapshot, setPreference: store.setPreference }), [snapshot, store]);
  return <AppearanceContext.Provider value={value}><ConfigProvider locale={locale} theme={themes[snapshot.resolved]} modal={{ centered: true }}>
    <style href="mothership-theme" precedence="theme">{themeVariables}</style><PageLeaveProvider>{children}</PageLeaveProvider>
  </ConfigProvider></AppearanceContext.Provider>;
}
