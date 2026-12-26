import { ConfigProvider, theme, type ConfigProviderProps } from "antd";
import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { forestForBrand, themeForBrand, type VisualTheme } from "./theme";
import { defaultBrand, type Brand } from "./brand";
import { PageLeaveProvider } from "./page-leave-guard";
import { createAppearanceStore, type AppearancePreference, type AppearanceSnapshot } from "./appearance";
import "./styles.css";

const BrandContext = createContext(defaultBrand);
const VisualThemeContext = createContext<VisualTheme | undefined>(undefined);

/** Reads the theme applied by the nearest provider. */
export function useVisualTheme(): VisualTheme | undefined {
  return useContext(VisualThemeContext);
}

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

/** Ant derives secondary shades, but must not dim an authored dark palette a second time. */
export function antThemes(brand: Brand, visualTheme?: VisualTheme) {
  const palettes = themeForBrand(brand, visualTheme);
  const algorithm: typeof theme.darkAlgorithm = (seed, previous) =>
    ({ ...theme.darkAlgorithm(seed, previous), ...palettes.dark.token });
  return { ...palettes, dark: { ...palettes.dark, algorithm } };
}

type ThemeProviderProps = {
  children: ReactNode; locale?: ConfigProviderProps["locale"]; brand?: Brand; visualTheme?: VisualTheme;
};

/** Nested previews inherit the appearance mode without replacing root variables. */
function ThemeSurface({ children, locale, brand = defaultBrand, visualTheme, root }: ThemeProviderProps & { root?: boolean }) {
  const { resolved } = useAppearance();
  const activeTheme = useMemo(() => visualTheme ?? forestForBrand(brand), [brand, visualTheme]);
  const themes = useMemo(() => antThemes(brand, activeTheme), [brand, activeTheme]);
  return <BrandContext.Provider value={brand}>
    <VisualThemeContext.Provider value={activeTheme}>
      <ConfigProvider locale={locale} theme={themes[resolved]} modal={{ centered: true }}>
        {root && <style>{themes.variables}</style>}
        <PageLeaveProvider>{children}</PageLeaveProvider>
      </ConfigProvider>
    </VisualThemeContext.Provider>
  </BrandContext.Provider>;
}

function RootThemeProvider(props: ThemeProviderProps) {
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
  return <AppearanceContext.Provider value={value}><ThemeSurface {...props} root/></AppearanceContext.Provider>;
}

/** Installs the shared theme once at the application root, including overlay portals. */
export function ThemeProvider(props: ThemeProviderProps) {
  return useContext(AppearanceContext) ? <ThemeSurface {...props}/> : <RootThemeProvider {...props}/>;
}
