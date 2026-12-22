import { currentLanguage, MessageError, translatedText, useT } from "@mothership/ui/i18n";
import * as React from "react";
import { Alert, Button, Card, Form, Input, Space, Spin, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import type { Register, SlotProps } from "@mothership/console-sdk/web";
import { extensionText, type CatalogItem } from "../contracts";
import { Settings, configurationClient } from "./settings";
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
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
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
    return this.state.failed ? <Alert type="error" title={translatedText("extensions.extensionFailedToRenderRefreshOr")} /> : this.props.children;
  }
}

const FeatureContext = React.createContext<CatalogItem["features"]>(undefined);
const unknownFeature = { status: "blocked", reason: "dependency" } as const;

function Entry({ api, item, name, source, context }: {
  api: BrowserApi; item: CatalogItem; name: string; source: "pages" | "slots"; context?: SlotProps[keyof SlotProps];
}) {
  const t = useT();
  // 只在安装或授权信息变化时重新注册；宿主重绘产生的新参数对象不能重置组件状态。
  const [View, setView] = React.useState<React.ElementType | MessageError>();
  const client = useQueryClient();
  // canCall 是同步接口，子组件本次渲染就要读到与 useFeature 相同的快照，不能等提交后再切换。
  const current = React.useRef(item);
  current.current = item;
  const key = item[source].find(entry => entry.key === name)?.feature;
  const status = key && item.features?.[key]?.status;
  React.useEffect(() => {
    const controller = new AbortController();
    const base = "/api/v1/extensions/" + item.id;
    const url = scoped(base + "/assets/" + item.digest, item.organizationId);
    const load = async () => {
      const mod: { register: Register } = await import(/* @vite-ignore */ url);
      if (controller.signal.aborted) return;
      function target(key: string, streaming: boolean, signal?: AbortSignal) {
        const operation = item.operations.find(o => o.key === key);
        if (!operation || !!operation.stream !== streaming) throw new MessageError("extensions.actionUnavailableOrInvocationMismatch");
        const organization = operation.access === "organization" || operation.access === "organizationAdmin";
        const path = scoped(base + "/operations/" + key + (streaming ? "/stream" : ""), organization ? item.organizationId : undefined);
        return { path, method: operation.method, signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal };
      }
      // 只刷新目录，不自动重放可能扣费的操作。调用者仍然收到原始异常。
      function rejected(error: unknown): never {
        if (!controller.signal.aborted) void client.invalidateQueries({ queryKey: ["extension-catalog"] });
        throw error;
      }
      const views = mod.register({
        React,
        useFeature(key) { return React.useContext(FeatureContext)?.[key] ?? unknownFeature; },
        useText() {
          useT();
          return (key, fallback) => extensionText(item.locales, currentLanguage(), key, fallback);
        },
        config: {
          canEdit: scope => !!item.configScopes?.includes(scope),
          read: scope => configurationClient(api, item, scope).read(controller.signal),
          update: (scope, revision, values) => configurationClient(api, item, scope).update(revision, values, controller.signal),
        },
        ui: { Button, Input, Alert, Space, Card, Typography, Form },
        api: {
          canCall: (key) => !controller.signal.aborted && current.current.operations.some(o =>
            o.key === key && (!o.feature || (current.current.features?.[o.feature] ?? unknownFeature).status !== "blocked")),
          async call(key, input, signal) {
            const targetOp = target(key, false, signal);
            return api(targetOp.path, targetOp.method, targetOp.method === "GET" ? undefined : input ?? {},
              targetOp.signal, { "X-Mothership-Generation": item.generation }).catch(rejected);
          },
          async *stream(key, input, signal) {
            const targetOp = target(key, true, signal);
            try { yield* streamOperation(api, targetOp.path, item.generation, input ?? {}, targetOp.signal); }
            catch (error) { rejected(error); }
          },
        },
      });
      const component = views[source]?.[name];
      if (!component) {
        setView(new MessageError("extensions.declarationAndModuleMismatch"));
        return;
      }
      setView(() => component);
    };
    void load().catch(() => {
      if (!controller.signal.aborted) setView(new MessageError("extensions.couldNotLoadEntryCheckThe"));
    });
    return () => controller.abort();
  }, [api, client, item.id, item.digest, item.generation, item.organizationId, item.configScopes, item.operations, item.locales, name, source]);
  if (status === "blocked") return <Alert type="warning" showIcon title={t("extensions.featureUnavailable")} />;
  if (View === undefined) return <Spin />;
  if (View instanceof MessageError) return <Alert type="error" title={t(View.key)} />;
  return <FeatureContext.Provider value={item.features}>
    {status === "degraded" && <Alert type="info" showIcon title={t("extensions.featureLimited")} />}
    {status === "unconfirmed" && <Alert type="info" showIcon title={t("extensions.featurePendingCheck")} />}
    <Boundary><View {...context} /></Boundary>
  </FeatureContext.Provider>;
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
  const t = useT();
  const pages = items.flatMap((item) => item.pages.filter(page => page.resourceType === resourceType).map((page) => ({ item, page, url: extensionPath(item.id, page.key) })));
  const match = pages.find((p) => p.url === path);
  if (loading) return <Spin />;
  if (!match) return <Alert type="warning" title={t("extensions.extensionPageDisabledOrInaccessible")}/>;
  return <React.Fragment key={path + match.item.generation + (match.item.organizationId ?? "")}>
    <Settings api={api} target={match.item} scopes={match.item.configScopes} />
    <Entry api={api} item={match.item} source="pages" name={match.page.key} />
  </React.Fragment>;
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
      label: extensionText(item.locales, currentLanguage(), "slots." + slot.key, slot.title),
      icon: slot.icon,
      children: <Entry key={`${item.id}:${slot.key}:${item.generation}:${item.organizationId ?? ""}`}
        api={api} item={item} source="slots" name={slot.key} context={context} />,
    }));
}
