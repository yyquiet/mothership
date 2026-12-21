import { isLanguageMessage, languageChannel, languageHandshake } from "../../language-sync.ts";

/** DSH owns its native setting. The console can exchange only Chinese and English with this tab. */
export function syncWorkbenchLanguage(ctx, consoleOrigin) {
  const locale = ctx.locale, form = ctx.configForms.get("locale");
  const shared = id => id === "zh" ? "zh-CN" : id === "en" ? "en-US" : null;
  let host = form.getSnapshot(), last = locale.getSnapshot();
  // Native clicks update Locale synchronously, before the Host confirms the write.
  let preference = host.value?.preference;
  let peer, link, pending, applying = false, localChoice;
  try {
    const language = sessionStorage.getItem("mothership:handoff-language");
    sessionStorage.removeItem("mothership:handoff-language");
    if (shared(language)) pending = { language: shared(language), type: "hello" };
  } catch { /* The console can still deliver its choice by message. */ }

  function post(type, language) {
    if (!peer || peer.closed) return;
    const message = { channel: languageChannel, type, link, language };
    if (type === "ready" && localChoice) message.localChoice = true;
    peer.postMessage(message, consoleOrigin);
  }
  const handshake = languageHandshake(() => {
    post("refresh");
    return !!peer && !peer.closed;
  });
  function apply() {
    if (!pending || host.status !== "ready") return;
    const { type, language } = pending;
    pending = undefined;
    // A focus/reload must not displace a deliberate choice of a DSH-only language.
    if (type === "hello" && preference && !shared(preference)) return;
    const next = language === "zh-CN" ? "zh" : "en";
    // An unavailable language pack can make the displayed fallback differ from the saved choice.
    if (next === locale.getSnapshot().active && (type === "hello" || preference === next)) return;
    preference = next;
    applying = true;
    try { locale.setLocale(next); } finally { applying = false; }
  }
  function receive(event) {
    const data = event.data;
    if (event.origin !== consoleOrigin || !isLanguageMessage(data)) return;
    if (data.type === "leaving" && peer && link === data.link && (!event.source || event.source === peer)) {
      handshake.start();
      return;
    }
    if (!event.source) return;
    if (data.type !== "hello" && data.type !== "change") return;
    if (!peer) {
      if (data.type !== "hello") return;
      peer = event.source;
      link = data.link;
    }
    if (event.source !== peer || link !== data.link) return;
    handshake.stop();
    if (data.type === "hello") post("ready");
    if (localChoice) {
      const choice = localChoice;
      localChoice = undefined;
      if (shared(choice)) post("change", shared(choice));
      return;
    }
    // A focus handshake can arrive while an explicit change is waiting for Host hydration.
    if (data.type === "change" || pending?.type !== "change") pending = data;
    apply();
  }
  const stopLocale = locale.subscribe(() => {
    const previous = last;
    last = locale.getSnapshot();
    const id = last.active;
    // Native clicks keep the same catalog and form snapshots, even while the Host is loading.
    if (applying || previous.active === id || previous.locales !== last.locales || form.getSnapshot() !== host) return;
    preference = id;
    pending = undefined;
    if (!peer) localChoice = id;
    else if (shared(id)) post("change", shared(id));
  });
  const stopForm = form.subscribe(() => {
    host = form.getSnapshot();
    preference = host.value?.preference;
    apply();
  });
  const refresh = () => post("refresh");
  const leaving = () => post("leaving");
  window.addEventListener("message", receive);
  window.addEventListener("focus", refresh);
  window.addEventListener("pageshow", refresh);
  window.addEventListener("pagehide", leaving);
  apply();
  return () => {
    handshake.stop();
    stopLocale();
    stopForm();
    window.removeEventListener("message", receive);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("pageshow", refresh);
    window.removeEventListener("pagehide", leaving);
  };
}
