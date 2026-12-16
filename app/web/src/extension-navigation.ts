import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { extensionPath, useCatalog } from "@mothership/console-extensions/web";
import type { ResourceType } from "@mothership/extension-resources/contracts";
import type { BrowserApi, Permissions } from "@mothership/ui";
import { basePage, contributions, type Page } from "./console-navigation";

/** Keep catalogs independent so reading a resource never requires access to installation management. */
export function useExtensionNavigation(api: BrowserApi, permissions: Permissions, organizationId: string | undefined, page: Page) {
  const scheduler = !!permissions["scheduler.read"];
  const schedulerStatus = useQuery({
    queryKey: ["/api/scheduler/status"], enabled: scheduler, refetchInterval: 60_000,
    queryFn: ({ signal }) => api<{ enabled: boolean }>("/api/scheduler/status", "GET", undefined, signal),
  });
  const resolvingScheduler = scheduler && page === "/scheduler";
  const manage = !!permissions["extension.manage"];
  const resources = !!permissions["extensionResource.read"];
  const catalog = useCatalog(api, organizationId);
  const types = useQuery({
    queryKey: ["/api/extension-resource-types", organizationId], enabled: resources, gcTime: 0, refetchInterval: 60_000,
    queryFn: ({ signal }) => api<ResourceType[]>("/api/extension-resource-types", "GET", undefined, signal),
  });
  const status = useQuery({
    queryKey: ["/api/console-extensions/directory-status", organizationId], enabled: manage, gcTime: 0, refetchInterval: 60_000,
    queryFn: ({ signal }) => api<{ hasDirectory: boolean }>("/api/console-extensions/directory-status", "GET", undefined, signal),
  });
  useEffect(() => {
    const refresh = () => {
      if (resources) void types.refetch();
      if (manage) void status.refetch();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [manage, resources, status.refetch, types.refetch]);

  const available = resources && types.isSuccess ? types.data : [];
  const hasDirectory = manage && (status.isSuccess ? status.data.hasDirectory : catalog.items.some(item => item.directory));
  const access = { hasDirectory, schedulerEnabled: scheduler && schedulerStatus.data?.enabled === true, ...contributions(permissions, catalog.items, available) };
  // A bound page must wait for both projections before deciding whether to redirect a bookmark.
  const base = basePage(page);
  const directory = page === "/enterprise-directories" && manage && !hasDirectory;
  const extension = base === "/extensions";
  const resource = base === "/extension-resources" && resources;
  const needsTypes = resource || extension && resources && catalog.items.some(item =>
    item.pages.some(entry => entry.resourceType && page === extensionPath(item.id, entry.key)));
  const needsPages = extension || resource && available.some(type => type.pageKey &&
    (base === page || page === `/extension-resources/${type.type}`));
  const resolving = (needsTypes || needsPages) && (catalog.fetching || resources && types.isFetching);
  const missing = !access.dynamic.has(page) && !access.aliases.has(page);
  const loading = (resolvingScheduler && schedulerStatus.isPending) || (needsTypes && types.isPending) || (needsPages && catalog.loading) || (directory && status.isPending) ||
    (resolving && page !== base && missing);
  // 后台刷新失败仍有上次确认的状态。不要因为临时错误卸载已打开的任务设置。
  const schedulerWarning = resolvingScheduler && schedulerStatus.isRefetchError && schedulerStatus.data.enabled;
  const error = resolvingScheduler && schedulerStatus.isLoadingError && schedulerStatus.error || needsTypes && types.error || needsPages && catalog.error || directory && status.error;
  const retry = () => {
    if (resolvingScheduler) void schedulerStatus.refetch();
    if (needsTypes) void types.refetch();
    if (needsPages) void catalog.refetch();
    if (directory) void status.refetch();
  };
  return { access, catalog, loading, error, schedulerWarning, retry };
}
