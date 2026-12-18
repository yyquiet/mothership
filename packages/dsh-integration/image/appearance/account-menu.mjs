import { msg } from "../locale.mjs";
import { createElement as h, useId, useRef, useState, useSyncExternalStore } from "react";
import { RestartDialog } from "./restart.mjs";

const paths = {
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  chevron: "m7 14 5-5 5 5", console: "M3 4h18v16H3z M3 9h18 M9 9v11",
  external: "M14 3h7v7 M21 3 11 13 M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  restart: "M12 2v9 M7 5a8 8 0 1 0 10 0",
  offline: "m3 3 18 18 M2 8a16 16 0 0 1 3-2 M9 5a16 16 0 0 1 13 3 M5 12a11 11 0 0 1 5-2 M15 10a11 11 0 0 1 4 2 M8.5 15.5a5 5 0 0 1 7 0 M12 19h.01",
  arrow: "M4 12h15 m-6-6 6 6-6 6",
  cloud: "M6 17a4 4 0 0 1-.5-8A6 6 0 0 1 17 8a4.5 4.5 0 0 1 0 9Z",
  local: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2 M1.5 20h21",
};

/** Small outline glyphs inherit the native footer and menu colors. */
export function glyph(name, className) {
  return h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", className, "aria-hidden": true }, h("path", { d: paths[name] }));
}

/** A native popover escapes the sidebar's overflow clip and handles outside clicks, focus order and Escape. */
export function AccountMenu({ account, wide, consoleUrl, connection }) {
  const identity = useSyncExternalStore(account.subscribe, account.getSnapshot);
  const failure = useSyncExternalStore(account.subscribe, account.getFailure);
  const connectionState = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
  const [target, setTarget] = useState(null);
  const trigger = useRef(null), popup = useRef(null);
  const id = useId();
  const name = identity?.name || identity?.email;
  const device = identity?.workbench;
  const kind = device?.source === "local" ? msg("localComputer") : msg("cloud");
  const deviceLabel = device?.source === "cloud" ? msg("cloudWorkspace") : device && `${kind} ${device.name}`;
  if (!identity && !consoleUrl && !target) return null;
  const position = () => {
    const anchor = trigger.current.closest(".ms-dsh-footer").getBoundingClientRect();
    popup.current.style.left = Math.max(8, Math.min(anchor.left, innerWidth - 220)) + "px";
    popup.current.style.bottom = Math.max(8, innerHeight - anchor.top + 4) + "px";
    popup.current.style.width = Math.min(innerWidth - 16, Math.max(204, anchor.width)) + "px";
  };
  return h("div", { className: "ms-dsh-account" },
    h("button", { className: "ms-dsh-console-link ms-dsh-account-trigger", type: "button", ref: trigger, popoverTarget: id, onClick: position,
      title: identity ? [name, identity.email, identity.organizationName, deviceLabel].filter(Boolean).join("\n") : msg("workspaceAccount"),
      "aria-label": (name || msg("workspaceAccount")) + msg("accountMenu") },
      h("span", { className: "ms-dsh-avatar", "aria-hidden": true }, name ? Array.from(name)[0].toLocaleUpperCase() : glyph("user")),
      wide && h("span", { className: "ms-dsh-account-lines" },
        h("span", { className: "ms-dsh-account-name" }, name || msg("workspaceAccount")),
        device && h("span", { className: "ms-dsh-workbench-label" }, glyph(device.source),
          device.source === "local" && h("span", { className: "ms-dsh-workbench-kind" }, kind),
          h("span", { className: "ms-dsh-workbench-name" }, device.source === "cloud" ? deviceLabel : device.name))),
      wide && glyph("chevron", "ms-dsh-end-icon")),
    h("div", { popover: "auto", id, ref: popup, className: "ms-dsh-account-menu" },
      failure && h("div", { className: "ms-dsh-menu-org", role: "status" }, msg(failure)),
      identity?.organizationName && h("div", { className: "ms-dsh-menu-org" }, identity.organizationName),
      consoleUrl && h("a", { href: consoleUrl, target: "_blank", rel: "noopener noreferrer", onClick: () => popup.current.hidePopover() },
        glyph("console"), msg("openConsole"), glyph("external", "ms-dsh-end-icon")),
      h("button", { type: "button", className: "ms-dsh-restart", disabled: !identity?.binding || connectionState !== "connected",
        onClick: () => { popup.current.hidePopover(); setTarget(identity); } }, glyph("restart"), msg("restartDSH"))),
    target && h(RestartDialog, { target, consoleUrl, onClose: () => { setTarget(null); trigger.current?.focus(); } }));
}
