import { expect, test } from "bun:test";
import { appearanceKey, createAppearanceStore } from "../appearance";

function browser(saved: string | null = null, dark = false) {
  const values = new Map<string, string>();
  if (saved !== null) values.set(appearanceKey, saved);
  const media = Object.assign(new EventTarget(), { matches: dark });
  const events = new EventTarget();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const store = createAppearanceStore({ storage, media, events });
  const unsubscribe = store.subscribe(() => {});
  return { store, storage, media, events, unsubscribe,
    system(value: boolean) { media.matches = value; media.dispatchEvent(new Event("change")); },
    external(key: string | null, newValue: string | null) { events.dispatchEvent(Object.assign(new Event("storage"), { key, newValue, storageArea: storage })); },
  };
}

test("appearance defaults to automatic and follows system changes", () => {
  const b = browser(null, true);
  try {
    expect(b.store.getSnapshot()).toEqual({ preference: "system", resolved: "dark" });
    b.system(false);
    expect(b.store.getSnapshot()).toEqual({ preference: "system", resolved: "light" });
  } finally { b.unsubscribe(); }
});

test("a pinned appearance survives system changes and is remembered", () => {
  const b = browser();
  try {
    b.store.setPreference("dark");
    b.system(true); b.system(false);
    expect(b.store.getSnapshot()).toEqual({ preference: "dark", resolved: "dark" });
    const reopened = createAppearanceStore({ storage: b.storage, media: b.media, events: b.events });
    expect(reopened.getSnapshot()).toEqual({ preference: "dark", resolved: "dark" });
    b.store.setPreference("system");
    expect(b.store.getSnapshot()).toEqual({ preference: "system", resolved: "light" });
  } finally { b.unsubscribe(); }
});

test("invalid stored preferences fall back to automatic", () => {
  const b = browser("invalid", true);
  try { expect(b.store.getSnapshot()).toEqual({ preference: "system", resolved: "dark" }); }
  finally { b.unsubscribe(); }
});

test("storage failures do not prevent changing appearance in this page", () => {
  const store = createAppearanceStore({
    storage: { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } },
    media: Object.assign(new EventTarget(), { matches: false }), events: new EventTarget(),
  });
  expect(store.getSnapshot()).toEqual({ preference: "system", resolved: "light" });
  store.setPreference("dark");
  expect(store.getSnapshot()).toEqual({ preference: "dark", resolved: "dark" });
});

test("other tabs can choose or clear appearance without reacting to unrelated preferences", () => {
  const b = browser(null, true);
  try {
    b.external(appearanceKey, "light");
    expect(b.store.getSnapshot()).toEqual({ preference: "light", resolved: "light" });
    b.external("other-setting", "dark");
    expect(b.store.getSnapshot()).toEqual({ preference: "light", resolved: "light" });
    b.external(null, null);
    expect(b.store.getSnapshot()).toEqual({ preference: "system", resolved: "dark" });
  } finally { b.unsubscribe(); }
});

test("unsubscribing releases browser listeners and resubscribing reads the current system", () => {
  const b = browser();
  b.unsubscribe(); b.system(true);
  expect(b.store.getSnapshot()).toEqual({ preference: "system", resolved: "light" });
  const off = b.store.subscribe(() => {});
  try { expect(b.store.getSnapshot()).toEqual({ preference: "system", resolved: "dark" }); }
  finally { off(); }
});

test("resubscribing observes preference changes made while no browser listeners were active", () => {
  const b = browser("light");
  b.unsubscribe();
  b.storage.setItem(appearanceKey, "dark");
  const off = b.store.subscribe(() => {});
  try { expect(b.store.getSnapshot()).toEqual({ preference: "dark", resolved: "dark" }); }
  finally { off(); }
});

test("failed writes retain the page's selection when subscriptions restart", () => {
  const store = createAppearanceStore({
    storage: { getItem: () => "light", setItem() { throw new Error("read only"); } },
    media: Object.assign(new EventTarget(), { matches: false }), events: new EventTarget(),
  });
  store.setPreference("dark");
  const off = store.subscribe(() => {});
  try { expect(store.getSnapshot()).toEqual({ preference: "dark", resolved: "dark" }); }
  finally { off(); }
});

test("accepting an external preference resumes storage reconciliation after a failed write", () => {
  let saved = "system";
  const storage = { getItem: () => saved, setItem() { throw new Error("read only"); } };
  const events = new EventTarget();
  const store = createAppearanceStore({ storage, media: Object.assign(new EventTarget(), { matches: false }), events });
  const off = store.subscribe(() => {});
  store.setPreference("dark");
  saved = "light";
  events.dispatchEvent(Object.assign(new Event("storage"), { key: appearanceKey, newValue: saved, storageArea: storage }));
  off();
  saved = "dark";
  const resumed = store.subscribe(() => {});
  try { expect(store.getSnapshot()).toEqual({ preference: "dark", resolved: "dark" }); }
  finally { resumed(); }
});
