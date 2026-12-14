import { newRequestId } from "@mothership/api/client";
const channelName = "mothership-account";
const storageKey = "mothership-account-change";
let channel: BroadcastChannel | undefined;
let listeners = 0;

function getChannel() {
  try { return channel ??= new BroadcastChannel(channelName); } catch { return undefined; }
}

/** Notifies other console tabs to re-read identity; never transports credentials or account data. */
export function publishAccountChange() {
  const current = getChannel();
  if (current) {
    current.postMessage({ type: "account-changed" });
    if (!listeners) { current.close(); channel = undefined; }
  } else {
    try { localStorage.setItem(storageKey, newRequestId()); } catch { /* Focus refetch remains available. */ }
  }
}

/** Observes browser-wide identity changes, releasing the channel after its last consumer leaves. */
export function subscribeAccountChanges(notify: () => void) {
  const current = getChannel(); listeners++;
  const onMessage = (event: MessageEvent) => { if (event.data?.type === "account-changed") notify(); };
  const onStorage = (event: StorageEvent) => { if (event.key === storageKey) notify(); };
  current?.addEventListener("message", onMessage);
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    current?.removeEventListener("message", onMessage);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
    if (--listeners === 0) { channel?.close(); channel = undefined; }
  };
}
