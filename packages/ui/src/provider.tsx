import { ConfigProvider, theme, type ConfigProviderProps } from "antd";
import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { themeForBrand } from "./theme";
import { defaultBrand, type Brand } from "./brand";
import { PageLeaveProvider } from "./page-leave-guard";
import { createAppearanceStore, type AppearancePreference, type AppearanceSnapshot } from "./appearance";
import "./styles.css";

const BrandContext = createContext(defaultBrand);

/** Public display values shared by authentication pages and the authenticated application shell. */
export function useBrand() {
  return useContext(BrandContext);
}

const AppearanceContext = createContext<(AppearanceSnapshot & { setPreference: (next: AppearancePreference) => void }) | null>(null);

/** Reads the global appearance policy and its current resolved palette. */
export function useAppearance() {
  const value = useContext(AppearanceContext);
  if (!value) throw new Error("Appearance controls require ThemeProvider");
  return value;
}

/** Installs the shared theme once at the application root, including overlay portals. */
export function ThemeProvider({ children, locale, brand = defaultBrand }: {
  children: ReactNode; locale?: ConfigProviderProps["locale"]; brand?: Brand;
}) {
  const themes = useMemo(() => {
    const palettes = themeForBrand(brand);
    return { ...palettes, dark: { ...palettes.dark, algorithm: theme.darkAlgorithm } };
  }, [brand]);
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
  return <BrandContext.Provider value={brand}><AppearanceContext.Provider value={value}>
    <ConfigProvider locale={locale} theme={themes[snapshot.resolved]} modal={{ centered: true }}>
      <style>{themes.variables}</style><PageLeaveProvider>{children}</PageLeaveProvider>
    </ConfigProvider>
  </AppearanceContext.Provider></BrandContext.Provider>;
}
