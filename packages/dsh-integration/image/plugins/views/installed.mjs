import { createElement as h, useCallback } from "react";
import { observedLabel, useMarketView } from "../view.mjs";

/** Only the Host ledger may identify an enterprise bundle, including one removed from the catalog. */
export function InstalledActions({ subject, actions, connection }) {
  const resolve = useCallback((signal) => actions.resolveManaged(subject.pkg, signal), [actions, subject.pkg]);
  const [, snapshot] = useMarketView(connection, resolve);
  const row = snapshot.list?.data;
  if (!row) return null;
  return h(
    "div",
    { className: "ms-plugin-market mp-installed" },
    h("span", null, "企业受管 · ", observedLabel[row.observed] ?? "未知"),
    row.policy === "denied" && h("span", null, "平台已停用"),
    actions.Controls && h(actions.Controls, { installation: row }),
  );
}
