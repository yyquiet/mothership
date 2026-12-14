import * as React from "react";
import { Alert, Button, Card, Form, Input, Space, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import type { Register, SlotProps } from "@mothership/console-sdk/web";
import type { CatalogItem } from "../contracts";
import { streamOperation } from "./stream";

function scoped(path: string, organizationId?: string) {
  return organizationId ? `${path}?organizationId=${encodeURIComponent(organizationId)}` : path;
}

/** Refresh permission-filtered contributions when returning to a previously open tab. */
export function useCatalog(api: BrowserApi, organizationId?: string) {
  const query = useQuery({
    queryKey: ["extension-catalog", organizationId],
    gcTime: 0,
    refetchInterval: 60_000,
    refetchOnWindowFocus: "always",
    queryFn: ({ signal }) => api<CatalogItem[]>(scoped("/api/console-extensions/catalog", organizationId), "GET", undefined, signal),
  });
  React.useEffect(() => {
    const refresh = () => {
      void query.refetch();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === "mothership.extension-catalog-change") refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("mothership:extension-catalog-change", refresh);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("mothership:extension-catalog-change", refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, [query.refetch]);
  return { items: query.isSuccess ? query.data : [], loading: query.isPending,
    fetching: query.isFetching, error: query.error, refetch: query.refetch };
}

/** Stable deep links use installation IDs and declared page keys only. */
export const extensionPath = (id: string, key: string) => "/extensions/" + id + "/" + key;

class Boundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <Alert type="error" title="扩展渲染失败，请刷新页面或联系管理员。" /> : this.props.children;
  }
}

function Entry({ api, item, name, source, context }: {
  api: BrowserApi; item: CatalogItem; name: string; source: "pages" | "slots"; context?: SlotProps[keyof SlotProps];
}) {
  // 只在安装或授权信息变化时重新注册；宿主重绘产生的新参数对象不能重置组件状态。
  const [View, setView] = React.useState<React.ElementType | null>();
  React.useEffect(() => {
    const controller = new AbortController();
    const base = "/api/v1/extensions/" + item.id;
    const url = scoped(base + "/assets/" + item.digest, item.organizationId);
    const load = async () => {
      const mod: { register: Register } = await import(/* @vite-ignore */ url);
      if (controller.signal.aborted) return;
      function target(key: string, streaming: boolean, signal?: AbortSignal) {
        const operation = item.operations.find(o => o.key === key);
        if (!operation || !!operation.stream !== streaming) throw Error("操作不可用或调用方式不匹配");
        const organization = operation.access === "organization" || operation.access === "organizationAdmin";
        const path = scoped(base + "/operations/" + key + (streaming ? "/stream" : ""), organization ? item.organizationId : undefined);
        return { path, method: operation.method, signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal };
      }
      const views = mod.register({
        React,
        ui: { Button, Input, Alert, Space, Card, Typography, Form },
        api: {
          canCall: (key) => item.operations.some((o) => o.key === key),
          async call(key, input, signal) {
            const targetOp = target(key, false, signal);
            return api(targetOp.path, targetOp.method, input ?? (targetOp.method === "POST" ? {} : undefined),
              targetOp.signal, { "X-Mothership-Generation": item.generation });
          },
          stream(key, input, signal) {
            const targetOp = target(key, true, signal);
            return streamOperation(api, targetOp.path, item.generation, input ?? {}, targetOp.signal);
          },
        },
      });
      const component = views[source]?.[name];
      if (!component) throw Error("声明与模块不匹配");
      setView(() => component);
    };
    void load().catch(() => {
      if (!controller.signal.aborted) setView(null);
    });
    return () => controller.abort();
  }, [api, item, name, source]);
  if (View === undefined) return <Spin />;
  if (!View) return <Alert type="error" title="入口加载失败，请检查扩展版本并刷新页面。" />;
  return <Boundary><View {...context} /></Boundary>;
}

/** Render a catalog entry or a recoverable error for a removed deep link. */
export function ExtensionView({
  api,
  items,
  path,
  loading,
  resourceType,
}: {
  api: BrowserApi;
  items: CatalogItem[];
  path: string;
  loading: boolean;
  resourceType?: string;
}) {
  const pages = items.flatMap((item) => item.pages.filter(page => page.resourceType === resourceType).map((page) => ({ item, page, url: extensionPath(item.id, page.key) })));
  const match = pages.find((p) => p.url === path);
  if (loading) return <Spin />;
  if (!match) return <Alert type="warning" title="扩展页面未启用或无权查看"/>;
  return <Entry key={path + match.item.generation + (match.item.organizationId ?? "")} api={api} item={match.item} source="pages" name={match.page.key} />;
}

type SlotTarget = {
  [P in keyof SlotProps]: keyof SlotProps[P] extends never ? [at: P] : [at: P, context: SlotProps[P]];
}[keyof SlotProps];

/** 只解析服务端已授权的挂载点。宿主决定展示容器，实际挂载时才加载扩展。 */
export function extensionSlots(api: BrowserApi, items: CatalogItem[], ...[at, context]: SlotTarget) {
  const matches: { item: CatalogItem; slot: CatalogItem["slots"][number] }[] = [];
  for (const item of items) {
    for (const slot of item.slots) if (slot.at === at) matches.push({ item, slot });
  }
  return matches
    .sort((a, b) => (a.slot.order ?? Infinity) - (b.slot.order ?? Infinity) ||
      a.item.key.localeCompare(b.item.key, "en") || a.slot.key.localeCompare(b.slot.key, "en"))
    .map(({ item, slot }) => ({
      key: "extension:" + item.id + ":" + slot.key,
      label: slot.title,
      icon: slot.icon,
      children: <Entry key={`${item.id}:${slot.key}:${item.generation}:${item.organizationId ?? ""}`}
        api={api} item={item} source="slots" name={slot.key} context={context} />,
    }));
}
