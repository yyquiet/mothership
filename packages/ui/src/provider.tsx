import { ConfigProvider, type ConfigProviderProps } from "antd";
import type { ReactNode } from "react";
import { mothershipTheme, themeVariables } from "./theme";
import { PageLeaveProvider } from "./page-leave-guard";
import "./styles.css";

/** Installs the shared theme once at the application root, including overlay portals. */
export function ThemeProvider({ children, locale }: { children: ReactNode; locale?: ConfigProviderProps["locale"] }) {
  return <ConfigProvider locale={locale} theme={mothershipTheme}>
    <style href="mothership-theme" precedence="theme">{themeVariables}</style><PageLeaveProvider>{children}</PageLeaveProvider>
  </ConfigProvider>;
}
