import { createRoot } from "react-dom/client";
import { App } from "antd";
import { ThemeProvider } from "@mothership/ui";
import zhCN from "antd/locale/zh_CN";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InvitationPage } from "@mothership/identity/web";
import { Console } from "./console";
import { pageLabels, type Page } from "./console-navigation";
import { request } from "./api";
import "./style.css";

function Invitation() { return <InvitationPage api={request}/>; }

const rootRoute = createRootRoute({ component: Outlet });
const inviteRoute = createRoute({ getParentRoute: () => rootRoute, path: "/invite", component: Invitation });
const pages = (Object.keys(pageLabels) as Page[]).map(path => createRoute({
  getParentRoute: () => rootRoute, path, component: function PageView() {
    const pathname = useRouterState({ select: state => state.location.pathname });
    return <Console page={(Object.hasOwn(pageLabels, pathname) ? pathname : "/") as Page}/>;
  },
}));
const router = createRouter({ routeTree: rootRoute.addChildren([inviteRoute, ...pages]) });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
  <ThemeProvider locale={zhCN}><App><QueryClientProvider client={client}><RouterProvider router={router}/></QueryClientProvider></App></ThemeProvider>,
);
