import { createRoot } from "react-dom/client";
import { App } from "antd";
import { ThemeProvider, brandIconUrl } from "@mothership/ui";
import zhCN from "antd/locale/zh_CN";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InvitationPage } from "@mothership/identity/web";
import { Console } from "./console";
import { pageLabels, type Page } from "./console-navigation";
import { request } from "./api";
import "./style.css";

document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href = brandIconUrl;

function Invitation() { return <InvitationPage api={request}/>; }

/** Keeps account state mounted across console routes, including browsers without persistent storage. */
function RootView() {
  const pathname = useRouterState({ select: state => state.location.pathname });
  const path = pathname === "/" ? pathname : pathname.replace(/\/+$/, "");
  return Object.hasOwn(pageLabels, path) ? <Console page={path as Page}/> : <Outlet/>;
}

const rootRoute = createRootRoute({ component: RootView });
const inviteRoute = createRoute({ getParentRoute: () => rootRoute, path: "/invite", component: Invitation });
const pages = (Object.keys(pageLabels) as Page[]).map(path => createRoute({
  getParentRoute: () => rootRoute, path, component: () => null,
}));
const router = createRouter({ routeTree: rootRoute.addChildren([inviteRoute, ...pages]) });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
  <ThemeProvider locale={zhCN}><App><QueryClientProvider client={client}><RouterProvider router={router}/></QueryClientProvider></App></ThemeProvider>,
);
