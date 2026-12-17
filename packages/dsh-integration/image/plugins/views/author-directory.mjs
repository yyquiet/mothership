import { pluginFeedback } from "../feedback.mjs";
import { msg } from "../../locale.mjs";
import { createElement as h, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, Empty } from "../view.mjs";

const entryLabel = entry => entry.id === "home" ? msg("homeDirectory") : entry.id === "workspace" ? msg("workspaceDirectoryRoot") : entry.name;

/** Browses only Host-issued workbench directory identities; no editable path or local computer picker. */
export function AuthorDirectoryPicker({ remote, selectedId, close, choose, onDenied }) {
  const [listing, setListing] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const request = useRef(null), current = useRef(selectedId);
  function failed(cause, signal) {
    if (signal.aborted) return;
    if ([401, 403].includes(cause?.status)) onDenied();
    else setError(cause ?? {});
  }
  async function load(id) {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller; current.current = id;
    setBusy(true); setError(false);
    try {
      const next = await remote("directories", { directoryId: id }, controller.signal);
      if (!controller.signal.aborted) setListing(next);
    } catch (cause) { failed(cause, controller.signal); }
    finally { if (request.current === controller && !controller.signal.aborted) setBusy(false); }
  }
  useLayoutEffect(() => { void load(selectedId); return () => request.current?.abort(); }, []);
  async function confirm() {
    if (!listing?.id || busy) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(false);
    try {
      const result = await remote("find-projects", { directoryId: listing.id }, controller.signal);
      if (!controller.signal.aborted) { choose(result, { id: listing.id, path: listing.path }); close(); }
    } catch (cause) { failed(cause, controller.signal); }
    finally { if (request.current === controller && !controller.signal.aborted) setBusy(false); }
  }
  return h(Dialog, { title: msg("chooseWorkspaceDirectory"), subtitle: msg("submissionsFindInDirectory"), confirm: true, className: "mp-directory-picker",
    close, busy, footer: [h(Button, { key: "cancel", disabled: busy, onClick: close }, msg("cancel")),
      h(Button, { key: "choose", primary: true, disabled: busy || error || !listing?.id, onClick: confirm }, busy ? msg("loading") : msg("searchThisDirectory"))] },
    h("p", { className: "mp-help" }, msg("chooseADirectoryInTheWorkspaceThe")),
    h("div", { className: "mp-directory-location" }, h("code", null, listing?.path || msg("workspaceDirectory")),
      listing?.id && h(Button, { link: true, disabled: busy, onClick: () => load(listing.parentId) }, msg("upOneLevel"))),
    error ? h("div", { role: "alert" }, pluginFeedback(error, "couldNotReadDirectoryRetryOrGo"),
      h(Button, { disabled: busy, onClick: () => load(current.current) }, msg("retry")),
      h(Button, { disabled: busy, onClick: () => load(listing?.parentId) }, msg("goUpOneLevel"))) :
      busy ? h("p", { role: "status" }, msg("loadingDirectories")) :
        listing && h("div", { className: "mp-directory-entries" }, ...listing.entries.map(entry =>
          h("div", { key: entry.id, className: "mp-directory-entry" }, h("span", null, "▱　", entryLabel(entry)),
            h(Button, { link: true, onClick: () => load(entry.id), "aria-label": msg("open") + entryLabel(entry) }, msg("open2")))),
          !listing.entries.length && h(Empty, { title: msg("noSubdirectories") }, msg("youCanSelectTheCurrentDirectory"))),
    listing?.partial && h("p", { className: "mp-help" }, msg("onlySomeDirectoriesAreShownChooseA")));
}
