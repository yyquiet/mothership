import { registerSubmissionSidebar } from "./submission-sidebar.mjs";
import { callPluginHost } from "./rpc.mjs";
import { pluginReason } from "./failures.mjs";
import { requestTrace } from "../api.mjs";
import { publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { installLocale, msg } from "../locale.mjs";
import { createElement as h } from "react";
import { newRequestId } from "@mothership/api/client";
import { publicCompositionIssues, publicPluginDiagnostic } from "@mothership/plugins/diagnostics";
import { dshPluginAuthorMethod } from "../../contracts.ts";
import { createMarketApi } from "./api.mjs";
import { createInstallActions } from "./install-actions.mjs";
import { PluginRestartPrompt } from "./views/restart.mjs";
import { marketStyles } from "./styles.mjs";
import { Catalog } from "./views/catalog.mjs";
import { InstalledActions } from "./views/installed.mjs";
import { AuthorForm } from "./views/author.mjs";
import { Submissions } from "./views/submissions.mjs";

export const inject = ["slots", "connection", "remote", "locale", "sessions", "uiSession", "sidebarRight", "sidebarRightTabs"];
const packageName = "@mothership/dsh-plugins";

/** Registers two native tabs and adds ledger-backed controls only to a confirmed managed bundle. */
export function registerMarket(ctx, { actions, AuthorForm, api = createMarketApi() } = {}) {
  let generation, binding, memory;
  // Both the resubmission source and the editable form belong to this authorized Host connection.
  const authorDraft = {
    get() {
      const current = ctx.connection.generation.getSnapshot()?.id;
      const tag = api.currentBinding();
      if (!memory || current !== generation || tag !== binding) {
        memory = {};
        generation = current;
        binding = tag;
      }
      return memory;
    },
    clear() {
      memory = undefined;
    },
  };
  if (AuthorForm)
    ctx.effect(() => {
      const unsubscribe = ctx.connection.generation.subscribe(() => {
        if (ctx.connection.generation.getSnapshot()?.id !== generation) authorDraft.clear();
      });
      return () => {
        unsubscribe();
        authorDraft.clear();
      };
    });
  ctx.effect(() => {
    const node = document.createElement("style");
    node.dataset.plugin = packageName;
    node.textContent = marketStyles;
    document.head.append(node);
    return () => node.remove();
  });
  for (const [id, label, component] of [
    ["catalog", () => msg("enterprisePlugins"), Catalog],
    ["submissions", () => msg("mySubmissions"), Submissions],
  ]) {
    ctx.slots.inject("plugins.tab", () =>
      ctx.slots.register({ name: "plugins.tab", id: packageName + "/" + id, label }, () =>
        h(component, { api, connection: ctx.connection, actions, AuthorForm, authorDraft }),
      ),
    );
  }
  ctx.slots.inject("plugins.detail.actions", () =>
    ctx.slots.register({ name: "plugins.detail.actions", id: packageName }, ({ subject }) => {
      return subject.kind === "bundle" && actions?.resolveManaged
        ? h(InstalledActions, { key: subject.pkg.name, actions, subject, connection: ctx.connection })
        : null;
    }),
  );
}

/** Native entry. Package and installation adapters are wired here by the managed image. */
export function apply(ctx) {
  installLocale(ctx, "mothership.plugins");
  const remote = async (binding, method, args, signal) => {
    signal?.throwIfAborted();
    const requestId = newRequestId();
    const invoke = (input, signal) =>
      callPluginHost(ctx.connection, api, dshPluginAuthorMethod, { ...input, binding }, signal);
    const cancel = () => {
      void invoke({ method: "cancel", requestId }, AbortSignal.timeout(5000)).catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const reply = await invoke({ ...args, method, requestId }, signal);
      signal?.throwIfAborted();
      if (reply.error) throw {
        issues: publicCompositionIssues(reply.issues), code: pluginReason(reply.error),
        status: reply.status, requestId: requestTrace(reply.requestId),
        location: publicPluginLocation(reply.location), diagnostic: publicPluginDiagnostic(reply.diagnostic),
      };
      return reply.ok;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };
  const author = (props) =>
    h(AuthorForm, { ...props, locale: ctx.locale, remote: (...args) => remote(props.api.currentBinding(), ...args) });
  const api = createMarketApi();
  registerSubmissionSidebar(ctx, api, remote);
  const actions = createInstallActions(ctx.connection, api);
  registerMarket(ctx, { api, AuthorForm: author, actions });
  // 自动安装也可能发生在会话页，提示不依赖成员打开插件目录。
  ctx.slots.inject("shell.overlay", () => ctx.slots.register({ name: "shell.overlay", id: packageName + "/restart" },
    () => h(PluginRestartPrompt, { api, actions, connection: ctx.connection, remote: ctx.remote })));
}
