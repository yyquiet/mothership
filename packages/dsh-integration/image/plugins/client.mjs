import { createElement as h } from "react";
import { createMarketApi } from "./api.mjs";
import { marketStyles } from "./styles.mjs";
import { Catalog } from "./views/catalog.mjs";
import { InstalledActions } from "./views/installed.mjs";
import { Submissions } from "./views/submissions.mjs";

export const inject = ["slots", "connection"];
const packageName = "@mothership/dsh-plugins";

/** Registers two native tabs and adds ledger-backed controls only to a confirmed managed bundle. */
export function registerMarket(ctx, { actions, AuthorForm } = {}) {
  const api = createMarketApi();
  ctx.effect(() => {
    const node = document.createElement("style");
    node.dataset.plugin = packageName;
    node.textContent = marketStyles;
    document.head.append(node);
    return () => node.remove();
  });
  for (const [id, label, component] of [
    ["catalog", "企业插件", Catalog],
    ["submissions", "我的投稿", Submissions],
  ]) {
    ctx.slots.inject("plugins.tab", () =>
      ctx.slots.register({ name: "plugins.tab", id: packageName + "/" + id, label: () => label }, () =>
        h(component, { api, connection: ctx.connection, actions, AuthorForm }),
      ),
    );
  }
  ctx.slots.inject("plugins.detail.actions", () =>
    ctx.slots.register({ name: "plugins.detail.actions", id: packageName }, ({ subject }) => {
      return subject.kind === "bundle" && actions?.resolveManaged
        ? h(InstalledActions, { actions, subject, connection: ctx.connection })
        : null;
    }),
  );
}

/** Native entry. Package and installation adapters are wired here by the managed image. */
export function apply(ctx) {
  registerMarket(ctx);
}
