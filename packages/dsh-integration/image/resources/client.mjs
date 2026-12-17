import { installLocale, msg } from "../locale.mjs";
import { createElement as h } from "react";
import { createResourceViewerApi } from "./api.mjs";
import { createResourceViewerState } from "./state.mjs";
import { resourceStyles } from "./styles.mjs";
import { ResourcePanel, ResourceIcon } from "./view.mjs";

const panelId = "mothership-resources";
export const inject = ["locale", "slots", "layout", "connection"];

/** Registers the resource panel within DSH's navigation, renderer, and connection lifetimes. */
export function apply(ctx) {
  installLocale(ctx, "mothership.resources");
  const viewer = createResourceViewerState({ api: createResourceViewerApi() });
  const navigation = { category: "model", query: "", breakdown: false, scroll: 0 };
  const leave = () => ctx.layout.selectPanel(null);

  ctx.effect(() => {
    const style = document.createElement("style");
    style.dataset.plugin = "@mothership/dsh-resources";
    style.textContent = resourceStyles;
    document.head.append(style);
    const visible = () => viewer.setVisible(document.visibilityState !== "hidden");
    const online = () => viewer.setOnline(navigator.onLine);
    const generation = () => viewer.setConnection(ctx.connection.generation.getSnapshot()?.id);
    visible();
    online();
    generation();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("offline", online);
    window.addEventListener("online", online);
    const unsubscribe = ctx.connection.generation.subscribe(generation);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("offline", online);
      window.removeEventListener("online", online);
      viewer.dispose();
      style.remove();
    };
  });

  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: panelId },
    () => h(ResourcePanel, { viewer, navigation, leave })));
  ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: panelId, order: 20, label: () => msg("resourcesUsage") },
    ({ size }) => h(ResourceIcon, { name: "layers", size })));
}
