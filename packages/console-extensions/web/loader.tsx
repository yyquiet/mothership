import * as React from "react";
import { Alert, Button, Card, Form, Input, Space, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import type { Register } from "@mothership/console-sdk/web";
import type { CatalogItem } from "../contracts";

/** Refresh permission-filtered contributions when returning to a previously open tab. */
export function useCatalog(api: BrowserApi, enabled: boolean, organizationId?: string) {
  const query = useQuery({
    queryKey: ["extension-catalog", organizationId],
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: "always",
    queryFn: ({ signal }) => api<CatalogItem[]>("/api/console-extensions/catalog", "GET", undefined, signal),
  });
  React.useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      void query.refetch();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [enabled, query.refetch]);
  return { items: enabled && !query.error ? (query.data ?? []) : [], loading: enabled && query.isPending };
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

function Entry({ api, item, name, knowledgeId }: { api: BrowserApi; item: CatalogItem; name: string; knowledgeId?: string }) {
  const [content, setContent] = React.useState<React.ReactNode>(<Spin />);
  React.useEffect(() => {
    const controller = new AbortController();
    const base = "/api/v1/extensions/" + item.id;
    const url = base + "/assets/" + item.digest;
    const load = async () => {
      const mod: { register: Register } = await import(/* @vite-ignore */ url);
      if (controller.signal.aborted) return;
      const views = mod.register({
        React,
        ui: { Button, Input, Alert, Space, Card, Typography, Form },
        api: {
          canCall: (key) => item.operations.some((o) => o.key === key),
          async call(key, input, signal) {
            const operation = item.operations.find((o) => o.key === key);
            if (!operation) throw Error("操作不可用");
            return api(
              base + "/operations/" + key,
              operation.method,
              input,
              signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
              { "X-Mothership-Generation": item.generation },
            );
          },
        },
      });
      const Page = views.pages?.[name],
        Tab = views.slots?.[name];
      if (knowledgeId && Tab) setContent(<Tab knowledgeId={knowledgeId} />);
      else if (!knowledgeId && Page) setContent(<Page />);
      else throw Error("声明与模块不匹配");
    };
    void load().catch(() => {
      if (!controller.signal.aborted) setContent(<Alert type="error" title="入口加载失败，请检查扩展版本并刷新页面。" />);
    });
    return () => controller.abort();
  }, [api, item, name, knowledgeId]);
  return <Boundary>{content}</Boundary>;
}

/** Render a catalog entry or a recoverable error for a removed deep link. */
export function ExtensionView({
  api,
  items,
  path,
  loading,
}: {
  api: BrowserApi;
  items: CatalogItem[];
  path: string;
  loading: boolean;
}) {
  const pages = items.flatMap((item) => item.pages.map((page) => ({ item, page, url: extensionPath(item.id, page.key) })));
  const match = pages.find((p) => p.url === path);
  if (loading) return <Spin />;
  if (!match)
    return (
      <Space orientation="vertical">
        {path !== "/extensions" && <Alert type="warning" title="扩展页面未启用或无权查看" />}
        {pages.length
          ? pages.map((p) => (
              <Button key={p.url} href={p.url}>
                {p.page.title}
              </Button>
            ))
          : "暂无可用页面"}
      </Space>
    );
  return <Entry key={path + match.item.generation} api={api} item={match.item} name={match.page.key} />;
}

/** Keep plugin keys separate from built-in knowledge tabs and other installations. */
export function extensionTabs(api: BrowserApi, items: CatalogItem[], knowledgeId: string) {
  return items.flatMap((item) =>
    item.slots.map((slot) => ({
      key: "extension:" + item.id + ":" + slot.key,
      label: slot.title,
      children: <Entry key={item.generation} api={api} item={item} name={slot.key} knowledgeId={knowledgeId} />,
    })),
  );
}
