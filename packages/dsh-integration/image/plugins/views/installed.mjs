import { createElement as h, useCallback, useEffect } from "react";
import { Button, Feedback, installationStatus, useMarketView } from "../view.mjs";

/** Only the Host ledger may identify an enterprise bundle, including one removed from the catalog. */
export function InstalledActions({ subject, actions, connection }) {
  const resolve = useCallback((signal) => actions.resolveManaged(subject.pkg, signal), [actions, subject.pkg]);
  const [state, snapshot] = useMarketView(connection, resolve);
  const row = snapshot.list?.data;
  const managed = (snapshot.list?.status === "ready" && !!row) || !!snapshot.list?.retryBackground;
  useEffect(() => {
    if (!managed) return;
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine && connection.generation.getSnapshot())
        void state.read("list", resolve, true);
    }, 5000);
    return () => clearInterval(timer);
  }, [managed, connection, state, resolve]);
  if (snapshot.list?.status === "ready" && row === null) return null;
  if (
    !snapshot.denied &&
    (["error", "unavailable"].includes(snapshot.list?.status) ||
      (snapshot.list?.status === "ready" &&
        (!row || typeof row.observed !== "string" || typeof row.policy !== "string")))
  )
    return h(
      "div",
      { className: "ms-plugin-market mp-installed", role: "status" },
      "企业管理状态暂时无法读取。",
      h(Button, { onClick: () => state.read("list", resolve) }, "重试"),
    );
  if (snapshot.list?.status !== "ready")
    return h(
      "div",
      { className: "ms-plugin-market mp-installed" },
      h("span", null, "企业管理状态"),
      h(Feedback, { result: snapshot.list, denied: snapshot.denied, retry: () => state.read("list", resolve) }),
    );
  return h(
    "div",
    { className: "ms-plugin-market mp-installed" },
    h("span", null, "企业受管 · ", installationStatus(row)),
    row.runningVia?.length > 0 && h("span", null, "组件使用方：", row.runningVia.join("、")),
    actions.Controls && h(actions.Controls, { installation: row, refresh: () => state.read("list", resolve) }),
  );
}
