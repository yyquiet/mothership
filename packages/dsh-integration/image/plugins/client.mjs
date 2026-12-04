import { createElement as h } from "react";
import { dshPluginAuthorMethod } from "../../contracts.ts";
import { createMarketApi } from "./api.mjs";
import { marketStyles } from "./styles.mjs";
import { Catalog } from "./views/catalog.mjs";
import { InstalledActions } from "./views/installed.mjs";
import { AuthorForm } from "./views/author.mjs";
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
  const remote = async (binding, method, args, signal) => {
    signal?.throwIfAborted();
    const requestId = crypto.randomUUID();
    const invoke = (input, signal) =>
      ctx.connection.rpc.call("/api", dshPluginAuthorMethod, { args: { input: { ...input, binding } } }, signal);
    const cancel = () => {
      void invoke({ method: "cancel", requestId }, AbortSignal.timeout(5000)).catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const reply = await invoke({ ...args, method, requestId }, signal);
      signal?.throwIfAborted();
      if (!reply.ok) throw new Error("Host unavailable");
      if (reply.value.error) throw { code: reply.value.error, status: reply.value.status };
      return reply.value.ok;
    } catch (error) {
      const status = /: HTTP (401|403)$/.exec(error?.message)?.[1];
      if (status) throw { status: Number(status) };
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };
  let generation, memory;
  // Drafts survive native tab navigation only within the same live Host connection.
  const author = (props) => {
    const current = ctx.connection.generation.getSnapshot()?.id;
    if (!memory || generation !== current) {
      generation = current;
      memory = {};
    }
    return h(AuthorForm, { ...props, remote: (...args) => remote(props.api.currentBinding(), ...args), memory });
  };
  registerMarket(ctx, { AuthorForm: author });
}
