import { msg } from "../locale.mjs";
import { createElement as h } from "react";

/** Personal ordinary-preset selection, separate from platform policy and Agent dependency loading. */
export function ResourcePreference({ item, snapshot, change, compact = false }) {
  if (!item.preference) return null;
  const pending = snapshot.preferencePending === item.id;
  const disabled = snapshot.status !== "ready" || !!snapshot.preferencePending;
  const enabled = item.preference.enabled;
  const control = h("button", { type: "button", role: "switch", className: "msr-switch", "aria-checked": enabled,
    "aria-label": msg("inStandardChats", { v0: enabled ? msg("disable") : msg("enable"), v1: item.name }), disabled, "aria-busy": pending || undefined,
    onClick: () => change(item.id, !enabled) }, h("span", { "aria-hidden": true }));
  if (compact) return h("div", { className: "msr-preference-compact" },
    h("span", { className: "msr-preference-state", "data-enabled": enabled }, pending ? msg("saving") : enabled ? msg("enabled") : msg("disabledInStandardChats")), control);
  return h("section", { className: "msr-preference-card", "aria-label": msg("standardChatResourcePreferences") },
    h("div", null, h("h3", null, msg("useInStandardChats")), h("p", { className: "msr-muted" },
      msg("appliesOnlyToStandardChatsInThis"))), control);
}

/** A knowledge binding exposes read-only retrieval capabilities, never upstream administration data. */
export function KnowledgeDetail() {
  return h("section", { className: "msr-detail-section" }, h("h3", null, msg("knowledgeBaseCapabilities")),
    h("ul", { className: "msr-knowledge-capabilities" }, [msg("viewKnowledgeBaseInformation"), msg("searchByMeaning"), msg("listAccessibleDocuments"), msg("readDocumentsAndSources")]
      .map(label => h("li", { key: label }, label))),
    h("p", { className: "msr-muted" }, msg("searchAndReadOnlyAdministratorsMaintainThe")));
}
