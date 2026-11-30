/** Browser-level policy; system leaves resolution to the current OS preference. */
export type AppearancePreference = "system" | "dark" | "light";
/** Concrete palette applied to components and the document. */
export type AppearanceMode = Exclude<AppearancePreference, "system">;
/** Shared storage key for same-origin tabs, independent of account navigation. */
export const appearanceKey = "mothership:appearance";

interface AppearanceEnvironment {
  storage?: Pick<Storage, "getItem" | "setItem">;
  media: { readonly matches: boolean; addEventListener(type: "change", listener: () => void): void; removeEventListener(type: "change", listener: () => void): void };
  events: Pick<EventTarget, "addEventListener" | "removeEventListener">;
}

/** The browser's selected policy and the palette currently resolved from it. */
export interface AppearanceSnapshot { preference: AppearancePreference; resolved: AppearanceMode }

const preference = (value: unknown): AppearancePreference => value === "light" || value === "dark" ? value : "system";

/** Owns browser-scoped appearance persistence and follows the OS only in automatic mode. */
export function createAppearanceStore({ storage, media, events }: AppearanceEnvironment) {
  let saved: AppearancePreference = "system";
  try { saved = preference(storage?.getItem(appearanceKey)); } catch { /* Private browsing may deny storage. */ }
  let snapshot: AppearanceSnapshot = { preference: saved, resolved: saved === "system" ? media.matches ? "dark" : "light" : saved };
  let memoryOnly = !storage;
  const listeners = new Set<() => void>();
  function update(next: AppearancePreference) {
    const resolved = next === "system" ? media.matches ? "dark" : "light" : next;
    if (next === snapshot.preference && resolved === snapshot.resolved) return;
    snapshot = { preference: next, resolved };
    for (const listener of listeners) listener();
  }
  const systemChanged = () => update(snapshot.preference);
  const storageChanged = (event: Event) => {
    const e = event as StorageEvent;
    if (e.key !== appearanceKey && e.key !== null) return;
    if (e.storageArea && e.storageArea !== storage) return;
    memoryOnly = !storage;
    update(preference(e.newValue));
  };
  return {
    getSnapshot: () => snapshot,
    setPreference(next: AppearancePreference) {
      try { storage?.setItem(appearanceKey, next); memoryOnly = !storage; }
      catch { memoryOnly = true; }
      update(next);
    },
    subscribe(listener: () => void) {
      if (!listeners.size) {
        media.addEventListener("change", systemChanged);
        events.addEventListener("storage", storageChanged);
        // Reconcile changes between creation and subscription, preserving a choice that could not be saved.
        if (!memoryOnly) {
          try { update(preference(storage!.getItem(appearanceKey))); } catch { /* Preserve the current page's policy. */ }
        }
      }
      listeners.add(listener);
      systemChanged();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          media.removeEventListener("change", systemChanged);
          events.removeEventListener("storage", storageChanged);
        }
      };
    },
  };
}
