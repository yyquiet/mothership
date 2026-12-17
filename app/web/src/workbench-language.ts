import { currentLanguage, selectLanguage, subscribeLanguage } from "@mothership/ui/i18n";
import { isLanguageMessage, languageChannel, languageHandshake } from "@mothership/dsh-integration/language-sync";

type Peer = {
  origin: string;
  link: string;
  handshake: ReturnType<typeof languageHandshake>;
  ready: boolean;
  pending?: string;
};
const peers = new Map<Window, Peer>();
let languageRevision = 0;

export type WorkbenchLaunch = { tab: Window; languageRevision: number };

/** A launch can wait for startup and connect before its origin is known. Count even same-language selections. */
export function beginWorkbenchLaunch(tab: Window): WorkbenchLaunch {
  return { tab, languageRevision };
}

function remember(peer: Peer) {
  // A surviving workspace can reattach after the launching console tab reloads.
  try { sessionStorage.setItem(languageChannel + ":" + peer.link, peer.origin); } catch { /* In-memory only. */ }
}

function forget(tab: Window, peer: Peer) {
  peer.handshake.stop();
  peers.delete(tab);
  try { sessionStorage.removeItem(languageChannel + ":" + peer.link); } catch { /* Storage blocked. */ }
}

function send(tab: Window, peer: Peer, type: "hello" | "change", language = currentLanguage()) {
  if (tab.closed) return forget(tab, peer);
  tab.postMessage({ channel: languageChannel, type, link: peer.link, language }, peer.origin);
}

function register(tab: Window, origin: string, link: string) {
  const peer: Peer = { origin, link, ready: false, handshake: languageHandshake(() => {
    send(tab, peer, "hello");
    return !tab.closed;
  }) };
  peers.set(tab, peer);
  return peer;
}

/** Register only windows created by this console and the exact origin issued by the connect API. */
export function linkWorkbench(launch: WorkbenchLaunch, origin: string) {
  const { tab } = launch;
  const link = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const peer = register(tab, origin, link);
  if (launch.languageRevision !== languageRevision) peer.pending = currentLanguage();
  remember(peer);
  peer.handshake.start();
}

export function startWorkbenchLanguages() {
  let publishing: Window | undefined;
  const receive = (event: MessageEvent) => {
    const data = event.data;
    if (!isLanguageMessage(data) || event.origin === "null") return;
    // During pagehide Chromium can discard event.source before message delivery. Only retry
    // an already registered handle in that case. A language change always needs a live source.
    if (data.type === "leaving") {
      for (const [tab, peer] of peers) {
        if (peer.origin === event.origin && peer.link === data.link && (!event.source || event.source === tab)) {
          peer.ready = false;
          peer.handshake.start();
        }
      }
      return;
    }
    if (!event.source || event.source === window || !("closed" in event.source)) return;
    const tab = event.source;
    let peer = peers.get(tab);
    if (!peer) {
      // Session storage is a reload fallback, never permission to replace a live source.
      if ([...peers.values()].some(known => known.link === data.link)) return;
      try {
        if (sessionStorage.getItem(languageChannel + ":" + data.link) !== event.origin) return;
      } catch { return; }
      peer = register(tab, event.origin, data.link);
    }
    if (event.origin !== peer.origin || data.link !== peer.link) return;
    if (data.type === "ready") {
      peer.handshake.stop();
      peer.ready = true;
      if (peer.pending && !data.localChoice) send(tab, peer, "change", peer.pending);
      peer.pending = undefined;
    }
    if (data.type === "change" && data.language) {
      peer.pending = undefined;
      publishing = tab;
      try { selectLanguage(data.language); } finally { publishing = undefined; }
    }
    if (data.type === "refresh") send(tab, peer, "hello");
  };
  const refresh = () => {
    for (const [tab, peer] of peers) send(tab, peer, "hello");
  };
  const leaving = () => {
    for (const [tab, peer] of peers) {
      if (!tab.closed) tab.postMessage({ channel: languageChannel, link: peer.link, type: "leaving" }, peer.origin);
    }
  };
  const unsubscribe = subscribeLanguage(() => {
    languageRevision++;
    for (const [tab, peer] of peers) {
      if (tab === publishing) continue;
      if (tab.closed) forget(tab, peer);
      else if (peer.ready) send(tab, peer, "change");
      else {
        // Before the plugin binds this window it accepts only hello, which preserves DSH-only preferences.
        peer.pending = currentLanguage();
        peer.handshake.start();
      }
    }
  });
  window.addEventListener("message", receive);
  window.addEventListener("pagehide", leaving);
  window.addEventListener("focus", refresh);
  window.addEventListener("pageshow", refresh);
  return () => {
    unsubscribe();
    for (const peer of peers.values()) peer.handshake.stop();
    window.removeEventListener("message", receive);
    window.removeEventListener("pagehide", leaving);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("pageshow", refresh);
  };
}
