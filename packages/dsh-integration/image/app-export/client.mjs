import { createElement as h } from "react";
import { installLocale, msg } from "../locale.mjs";
import { createExportApi } from "./api.mjs";
import { ExportPage } from "./view.mjs";

export const inject = ["slots", "connection", "locale"];

/** Register a native tab only after the original browser binding has proven export access. */
export function apply(ctx) {
  installLocale(ctx, "mothership.app-export");
  ctx.effect(() => {
    let controller, dispose, api;
    const clear = () => {
      controller?.abort();
      dispose?.();
      dispose = undefined;
    };
    const refresh = () => {
      clear();
      const current = (controller = new AbortController());
      if (!ctx.connection.generation.getSnapshot()) return;
      api = createExportApi(ctx.connection, () => {
        if (current === controller) clear();
      });
      void api
        .list(current.signal)
        .then(() => {
          if (!current.signal.aborted)
            dispose = ctx.slots.inject("plugins.tab", () =>
              ctx.slots.register(
                {
                  name: "plugins.tab",
                  id: "@mothership/dsh-app-export/export",
                  label: () => msg("exportApplication"),
                },
                () => h(ExportPage, { api }),
              ),
            );
        })
        .catch(() => {});
    };
    const visible = () => {
      if (document.hidden) return;
      if (dispose) void api.list(controller.signal).catch(() => {});
      else refresh();
    };
    document.addEventListener("visibilitychange", visible);
    refresh();
    const unsubscribe = ctx.connection.generation.subscribe(refresh);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      unsubscribe();
      clear();
    };
  });
}
