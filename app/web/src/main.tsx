import { useState } from "react";
import type { VisualTheme } from "@mothership/ui/theme";
import { SetConsoleTheme, usePublicTheme } from "./console-theme";
import { createRoot } from "react-dom/client";
import { App } from "antd";
import { readApiData } from "@mothership/api/client";
import { ThemeProvider } from "@mothership/ui";
import { brandIcon, createBrandStore } from "@mothership/ui/brand";
import { startLanguageSync, useLanguage } from "@mothership/ui/i18n";
import type { Brand } from "@mothership/ui/brand";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InvitationPage } from "@mothership/identity/web";
import { startWorkbenchLanguages } from "./workbench-language";
import { Console } from "./console";
import { isPage, paths, type Page } from "./console-navigation";
import { request } from "./api";
import "./style.css";

function Invitation() { usePublicTheme(); return <InvitationPage api={request}/>; }

/** Keeps account state mounted across console routes, including browsers without persistent storage. */
function RootView() {
  const pathname = useRouterState({ select: state => state.location.pathname });
  const path = pathname === "/" ? pathname : pathname.replace(/\/+$/, "");
  // Malformed extension bookmarks still enter the shell for the unavailable-page fallback.
  if (/^\/(extensions|extension-resources)\//.test(path)) return <Console page={path as Page}/>;
  return isPage(path) ? <Console page={path}/> : <Outlet/>;
}

const rootRoute = createRootRoute({ component: RootView });
const inviteRoute = createRoute({ getParentRoute: () => rootRoute, path: "/invite", component: Invitation });
const extensionRoute = createRoute({ getParentRoute: () => rootRoute, path: "/extensions/$id/$pageKey", component: () => null });
const resourceRoute = createRoute({ getParentRoute: () => rootRoute, path: "/extension-resources/$type", component: () => null });
const pages = paths.map(path => createRoute({
  getParentRoute: () => rootRoute, path, component: () => null,
}));
const router = createRouter({ routeTree: rootRoute.addChildren([inviteRoute, extensionRoute, resourceRoute, ...pages]) });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const stopLanguageSync = startLanguageSync();
const stopWorkbenchLanguages = startWorkbenchLanguages();
if (import.meta.hot) import.meta.hot.dispose(() => { stopWorkbenchLanguages(); stopLanguageSync(); });

const root = createRoot(document.getElementById("root")!);
const appearance = createBrandStore(async signal => readApiData(await request.raw("/api/console-extensions/appearance", {
  signal, cache: "no-store", redirect: "error",
})));
const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')!;
let previousTitle: string | undefined;
function ConsoleRoot({ brand }: { brand: Brand }) {
  const { locale } = useLanguage();
  const [visualTheme, setVisualTheme] = useState<VisualTheme>();
  return <SetConsoleTheme.Provider value={setVisualTheme}><ThemeProvider locale={locale} brand={brand} visualTheme={visualTheme}>
    <App><QueryClientProvider client={client}><RouterProvider router={router}/></QueryClientProvider></App>
  </ThemeProvider></SetConsoleTheme.Provider>;
}

appearance.subscribe(() => {
  const brand = appearance.getSnapshot();
  const title = brand.title ?? brand.name;
  // Replacing just the palette must leave an active account's title suffix intact.
  if (previousTitle !== title) document.title = previousTitle = title;
  icon.type = brand.favicon || brand.logo ? "image/png" : "image/svg+xml";
  icon.href = brandIcon(brand);
  root.render(<ConsoleRoot brand={brand}/>);
});
appearance.start();
