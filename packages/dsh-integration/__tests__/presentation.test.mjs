import { describe, expect, test } from "bun:test";
import { defaultBrand } from "@mothership/ui/brand";
import { createPresentationStore } from "../image/workbench/presentation.mjs";

import { colors, darkColors } from "@mothership/ui/theme";
import { createWorkbenchAccount } from "../image/workbench/account.mjs";

const native = { themeApiVersion: 1, light: { ...colors, link: colors.brand }, dark: { ...darkColors, link: darkColors.brand }, font: "serif" };
let seq = 0;
const apiResponse = (data, status = 200) => {
  const requestId = `req-${++seq}`;
  return new Response(JSON.stringify({ data, requestId }), {
    status,
    headers: { "Content-Type": "application/json", "X-Request-Id": requestId },
  });
};

describe("workbench presentation store", () => {
  test("publishes brand and visualTheme atomically, deduplicates across unique requestIds, and keeps state on transient errors", async () => {
    const brand = { name: "Acme", preset: "ocean" };
    const visualTheme = { ...native, scene: "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA" };
    let nextResponse = () => apiResponse({ brand, visualTheme, themeKey: "orbital" });
    let decodeCalls = 0;
    const store = createPresentationStore({
      consoleUrl: "https://console.example.test",
      fetchAppearance: async () => nextResponse(),
      decodeImages: async () => { decodeCalls++; return true; },
    });
    let notifications = 0;
    store.subscribe(() => { notifications++; });

    await store.refresh();
    expect(notifications).toBe(1);
    expect(decodeCalls).toBe(1);
    expect(store.getSnapshot()).toEqual({ brand, visualTheme, themeKey: "orbital" });
    const firstThemeRef = store.getSnapshot().visualTheme;

    // Identical unwrapped data with a fresh requestId must be a zero-cost no-op.
    await store.refresh();
    expect(notifications).toBe(1);
    expect(decodeCalls).toBe(1);
    expect(store.getSnapshot().visualTheme).toBe(firstThemeRef);

    // Brand-only change with identical visualTheme JSON must preserve visualTheme object identity.
    const updatedBrand = { name: "Acme Corp", preset: "ocean" };
    nextResponse = () => apiResponse({ brand: updatedBrand, visualTheme, themeKey: "orbital" });
    await store.refresh();
    expect(notifications).toBe(2);
    expect(decodeCalls).toBe(2);
    expect(store.getSnapshot().brand).toEqual(updatedBrand);
    expect(store.getSnapshot().visualTheme).toBe(firstThemeRef);

    // Restore original brand before testing error retention.
    nextResponse = () => apiResponse({ brand, visualTheme, themeKey: "orbital" });
    await store.refresh();
    expect(notifications).toBe(3);
    expect(decodeCalls).toBe(3);
    expect(store.getSnapshot().visualTheme).toBe(firstThemeRef);

    // Transient 503 or network failure retains the active presentation.
    nextResponse = () => new Response("unavailable", { status: 503 });
    await store.refresh();
    expect(notifications).toBe(3);
    expect(store.getSnapshot()).toEqual({ brand, visualTheme, themeKey: "orbital" });

    nextResponse = () => { throw new TypeError("Failed to fetch"); };
    await store.refresh();
    expect(notifications).toBe(3);
    expect(store.getSnapshot()).toEqual({ brand, visualTheme, themeKey: "orbital" });

    // Valid 200 clearing visualTheme immediately clears theme & themeKey while keeping brand without re-decoding brand images.
    nextResponse = () => apiResponse({ brand, visualTheme: null });
    await store.refresh();
    expect(notifications).toBe(4);
    expect(decodeCalls).toBe(3);
    expect(store.getSnapshot()).toEqual({ brand, visualTheme: undefined, themeKey: undefined });

    // Re-apply theme, then explicit 401 clears both brand and theme.
    nextResponse = () => apiResponse({ brand, visualTheme, themeKey: "orbital" });
    await store.refresh();
    expect(store.getSnapshot().themeKey).toBe("orbital");
    nextResponse = () => new Response(null, { status: 401 });
    await store.refresh();
    expect(store.getSnapshot()).toEqual({ brand: defaultBrand, visualTheme: undefined, themeKey: undefined });
  });

  test("a scene hint is scoped to the live key, digest and handoff while brand changes remain visible", async () => {
    const digest = "a".repeat(64);
    const scene = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
    const full = { brand: null, visualTheme: { ...native, scene }, digest, themeKey: "illustrated" };
    const hit = { ...full, brand: { name: "Acme" }, visualTheme: null, unchanged: true };
    const hints = [];
    let data = full;
    const store = createPresentationStore({
      consoleUrl: "https://console.example.test",
      fetchAppearance: async (_, hint) => { hints.push(hint); return apiResponse(data); },
      decodeImages: async () => true,
    });
    await store.refresh();
    const first = store.getSnapshot().visualTheme;
    expect(first.scene).toBe(scene);
    data = hit;
    await store.refresh();
    await store.refresh();
    expect(store.getSnapshot().visualTheme).toBe(first);
    expect(store.getSnapshot().brand.name).toBe("Acme");
    for (const reset of [{ ...hit, themeKey: "other" }, { ...hit, digest: "b".repeat(64) }, { brand: null, visualTheme: null }]) {
      data = reset;
      await store.refresh();
      expect(store.getSnapshot().visualTheme).toBeUndefined();
      data = full;
      await store.refresh();
      expect(store.getSnapshot().visualTheme.scene).toBe(scene);
    }
    expect(hints).toEqual([undefined, digest, digest, digest, undefined, digest, undefined, digest, undefined]);
  });

  test("explicit revocation clears the theme before a brand timeout and permits the old payload to return", async () => {
    const brand = { name: "Initial" };
    const original = { brand, visualTheme: native, themeKey: "custom" };
    const revoked = { brand: { name: "Updated" }, visualTheme: null };
    let payload = original;
    let stall = true;
    const decoding = Promise.withResolvers();
    const store = createPresentationStore({
      consoleUrl: "https://console.example.test", timeoutMs: 40,
      fetchAppearance: async () => apiResponse(payload),
      decodeImages: async (next, signal) => {
        if (!stall || next.name !== "Updated") return true;
        decoding.resolve();
        return new Promise(resolve => signal.addEventListener("abort", () => resolve(false), { once: true }));
      },
    });
    await store.refresh();
    expect(store.getSnapshot()).toEqual(original);
    payload = revoked;
    const pending = store.refresh();
    await decoding.promise;
    const cleared = { brand, visualTheme: undefined, themeKey: undefined };
    expect(store.getSnapshot()).toEqual(cleared);
    await pending;
    expect(store.getSnapshot()).toEqual(cleared);
    payload = original;
    await store.refresh();
    expect(store.getSnapshot()).toEqual(original);
    payload = revoked;
    stall = false;
    await store.refresh();
    expect(store.getSnapshot()).toEqual({ ...cleared, brand: revoked.brand });
  });

  test("switching from theme A to B clears A before a stalled brand decode, stays cleared on repeated timeouts, and commits B upon recovery", async () => {
    const brandA = { name: "Brand A" };
    const brandB = { name: "Brand B", logo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=" };
    const themeB = { ...native, font: "sans" };
    const payloadA = { brand: brandA, visualTheme: native, themeKey: "theme-a" };
    const payloadB = { brand: brandB, visualTheme: themeB, themeKey: "theme-b" };
    let payload = payloadA;
    let stall = true;
    const decoding = Promise.withResolvers();
    const store = createPresentationStore({
      consoleUrl: "https://console.example.test",
      timeoutMs: 40,
      fetchAppearance: async () => apiResponse(payload),
      decodeImages: async (next, signal) => {
        if (!stall || next.name !== "Brand B") return true;
        decoding.resolve();
        return new Promise(resolve => signal.addEventListener("abort", () => resolve(false), { once: true }));
      },
    });

    await store.refresh();
    expect(store.getSnapshot()).toEqual(payloadA);

    // Theme A is replaced by B alongside a new brand image whose decode times out.
    payload = payloadB;
    const first = store.refresh();
    await decoding.promise;
    const cleared = { brand: brandA, visualTheme: undefined, themeKey: undefined };
    expect(store.getSnapshot()).toEqual(cleared);
    await first;
    expect(store.getSnapshot()).toEqual(cleared);

    // Another stalled refresh must keep A revoked.
    await store.refresh();
    expect(store.getSnapshot()).toEqual(cleared);

    // Once brand decoding recovers, B and Brand B commit atomically.
    stall = false;
    await store.refresh();
    expect(store.getSnapshot()).toEqual(payloadB);
  });

  test("brand image decode failure preserves visualTheme, decode timeout retains active brand, and overlapping refreshes abort superseded signals", async () => {
    const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=";
    const brandWithLogo = { name: "Acme", logo };
    const visualTheme = { ...native, font: "sans" };

    // Genuine image decode failure (non-aborted) falls back brand without wiping visualTheme.
    const failedDecode = createPresentationStore({
      consoleUrl: "https://console.example.test",
      fetchAppearance: async () => apiResponse({ brand: brandWithLogo, visualTheme, themeKey: "orbital" }),
      decodeImages: async () => false,
    });
    await failedDecode.refresh();
    expect(failedDecode.getSnapshot()).toEqual({ brand: defaultBrand, visualTheme, themeKey: "orbital" });

    // Timeout during decodeImages on a refresh retains the previously loaded custom brand.
    let nextBrand = brandWithLogo;
    let slowDecode = false;
    const timed = createPresentationStore({
      consoleUrl: "https://console.example.test",
      timeoutMs: 40,
      fetchAppearance: async () => apiResponse({ brand: nextBrand, visualTheme, themeKey: "orbital" }),
      decodeImages: async (_b, signal) => {
        if (!slowDecode) return true;
        return new Promise(resolve => signal.addEventListener("abort", () => resolve(false), { once: true }));
      },
    });
    await timed.refresh();
    expect(timed.getSnapshot().brand).toEqual(brandWithLogo);
    nextBrand = { name: "Acme Updated", logo };
    slowDecode = true;
    await timed.refresh();
    expect(timed.getSnapshot().brand).toEqual(brandWithLogo);

    // Overlapping refresh aborts the superseded signal.
    const signals = [];
    const overlapping = createPresentationStore({
      consoleUrl: "https://console.example.test",
      fetchAppearance: signal => {
        signals.push(signal);
        if (signals.length === 1) {
          return new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        }
        return Promise.resolve(apiResponse({ brand: { name: "Latest" }, visualTheme: null }));
      },
    });
    const first = overlapping.refresh();
    const second = overlapping.refresh();
    await second;
    await first;
    expect(signals[0].aborted).toBe(true);
    expect(overlapping.getSnapshot().brand).toEqual({ name: "Latest" });

    // !consoleUrl still unwraps brand from the envelope without applying visualTheme.
    const unmanaged = createPresentationStore({
      consoleUrl: undefined,
      fetchAppearance: async () => apiResponse({ brand: { name: "Acme", preset: "plum" }, visualTheme, themeKey: "orbital" }),
    });
    await unmanaged.refresh();
    expect(unmanaged.getSnapshot()).toEqual({
      brand: { name: "Acme", preset: "plum" },
      visualTheme: undefined,
      themeKey: undefined,
    });
  });

  test("a revoked handoff rejects late responses, including after account denial or an appearance timeout", async () => {
    for (const status of [401, 403, null]) {
      const response = Promise.withResolvers();
      const payload = { brand: { name: "Acme" }, visualTheme: native, themeKey: "a" };
      let calls = 0;
      let signal;
      const store = createPresentationStore({ consoleUrl: "https://console.example.test", timeoutMs: 20,
        fetchAppearance: s => { signal = s; return ++calls === 1 ? apiResponse(payload) : response.promise; } });
      await store.refresh();
      expect(store.getSnapshot().themeKey).toBe("a");
      const late = store.refresh();
      if (status) {
        const account = createWorkbenchAccount(async () => new Response(null, { status }), store.revoke);
        await account.refresh();
      } else {
        await Bun.sleep(30);
        store.revoke();
      }
      expect(signal.aborted).toBe(true);
      response.resolve(apiResponse(payload));
      await late;
      await store.refresh();
      expect(calls).toBe(2);
      expect(store.getSnapshot()).toEqual({ brand: defaultBrand, visualTheme: undefined, themeKey: undefined });
    }
  });

  test.each([401, 503])("only a fresh connection check retries failed appearance and account reads (%i)", async status => {
    const payload = { brand: { name: "Cloud" }, visualTheme: native, themeKey: "orbital" };
    let calls = 0;
    let failing = false;
    const fetcher = data => () => {
      calls++;
      return failing ? new Response(null, { status }) : apiResponse(data);
    };
    const store = createPresentationStore({ consoleUrl: "https://console.example.test", fetchAppearance: fetcher(payload) });
    const identity = { name: "Pat", email: "pat@example.test", organizationName: "Cloud" };
    const account = createWorkbenchAccount(fetcher(identity), store.revoke);
    const check = () => {
      const resume = [store.beginConnectionCheck(), account.beginConnectionCheck()];
      return () => Promise.all(resume.map(callback => callback()));
    };
    await store.refresh();
    await account.refresh();
    const stale = check();
    failing = true;
    await store.refresh();
    expect(store.getSnapshot().themeKey).toBe(status === 401 ? undefined : "orbital");
    await account.refresh();
    expect(account.getSnapshot()).toBeNull();
    failing = false;
    await stale();
    expect(calls).toBe(4);
    const verified = check();
    await verified();
    await verified();
    await check()();
    expect(calls).toBe(6);
    expect(store.getSnapshot()).toEqual(payload);
    expect(account.getSnapshot()).toEqual(identity);
  });

  test.each([[401, true], [401, false], [503, true], [503, false]])(
    "a verified reconnect supersedes delayed %i reads, probe first = %s", async (status, probeFirst) => {
      const old = Promise.withResolvers();
      const payload = { brand: { name: "Recovered" }, visualTheme: native, themeKey: "new" };
      const identity = { name: "Pat", email: "pat@example.test", organizationName: "Cloud" };
      let reads = 0;
      const fetcher = data => () => ++reads <= 2 ? old.promise : apiResponse(data);
      const store = createPresentationStore({ consoleUrl: "https://console.example.test", fetchAppearance: fetcher(payload) });
      const account = createWorkbenchAccount(fetcher(identity), store.revoke);
      const startProbe = () => [store.beginConnectionCheck(true), account.beginConnectionCheck(true)];
      const probe = probeFirst ? startProbe() : undefined;
      const pending = Promise.all([store.refresh(), account.refresh()]);
      const success = probe ?? startProbe();
      await store.beginConnectionCheck()();
      await account.beginConnectionCheck()();
      expect(reads).toBe(2);
      await Promise.all(success.map(resume => resume()));
      expect(reads).toBe(4);
      old.resolve(new Response(null, { status }));
      await pending;
      expect(account.getSnapshot()).toEqual(identity);
      expect(store.getSnapshot()).toEqual(payload);
    });

  test("connection denial clears account data and blocks late results and further refreshes", async () => {
    const late = Promise.withResolvers();
    const identity = { name: "Pat", email: "pat@example.test", organizationName: "Cloud" };
    let calls = 0;
    const account = createWorkbenchAccount(() => ++calls === 1 ? apiResponse(identity) : late.promise);
    await account.refresh();
    expect(account.getSnapshot()).toEqual(identity);
    const pending = account.refresh();
    const resume = account.beginConnectionCheck(true);
    account.revoke();
    expect(account.getSnapshot()).toBeNull();
    late.resolve(apiResponse(identity));
    await pending;
    await resume();
    await account.refresh();
    expect(calls).toBe(2);
    expect(account.getSnapshot()).toBeNull();
    expect(account.getFailure()).toBe("workspaceAccessExpiredOpenTheWorkspaceAgain");
  });

  test("a bare-brand gateway can authorize a fresh read after temporary 401, never after 403", async () => {
    const brand = { name: "Acme" };
    const replies = [apiResponse(brand), new Response(null, { status: 401 }), apiResponse(brand), new Response(null, { status: 403 })];
    const store = createPresentationStore({ fetchAppearance: () => replies.shift() ?? apiResponse(brand) });
    for (const expected of [brand, defaultBrand, brand, defaultBrand, defaultBrand]) {
      await store.refresh();
      expect(store.getSnapshot().brand).toEqual(expected);
    }
  });

  test("an account 401 or a late successful probe cannot undo a connection denial or forbidden read", async () => {
    for (const denied of [undefined, 403]) {
      let calls = 0;
      const store = createPresentationStore({ consoleUrl: "https://console.example.test",
        fetchAppearance: () => { calls++; return apiResponse({ brand: { name: "Old" } }); } });
      store.revoke(401);
      const stale = store.beginConnectionCheck();
      store.revoke(denied);
      store.revoke(401);
      await stale();
      await store.beginConnectionCheck()();
      await store.refresh();
      expect(calls).toBe(0);
      expect(store.getSnapshot().brand).toBe(defaultBrand);
    }
  });

  test("unknown visual protocols and legacy replies clear the theme and key together", async () => {
    const brand = { name: "Acme" };
    const selected = { brand, visualTheme: native, themeKey: "a" };
    let payload;
    const store = createPresentationStore({ consoleUrl: "https://console.example.test", fetchAppearance: () => apiResponse(payload) });
    for (const response of [{ ...selected, visualTheme: { ...native, themeApiVersion: 2 } },
      { ...selected, visualTheme: { ...native, light: null } }, brand, null]) {
      payload = selected;
      await store.refresh();
      expect(store.getSnapshot()).toEqual(selected);
      payload = response;
      await store.refresh();
      expect(store.getSnapshot()).toEqual({ brand: payload ? brand : defaultBrand, visualTheme: undefined, themeKey: undefined });
    }
  });

  test("an explicit change supersedes an initial success before a failed refresh but keeps a denial terminal", async () => {
    const originalWindow = globalThis.window;
    globalThis.window = new EventTarget();
    try {
      for (const status of [200, 403]) {
        const initial = Promise.withResolvers();
        let calls = 0;
        const store = createPresentationStore({ consoleUrl: "https://console.example.test",
          fetchAppearance: () => ++calls === 1 ? initial.promise : new Response(null, { status: 503 }) });
        const stop = store.start();
        window.dispatchEvent(new Event("mothership:appearance-change"));
        initial.resolve(apiResponse({ brand: { name: "Old" }, visualTheme: native, themeKey: "old" }, status));
        await Bun.sleep(10);
        expect(calls).toBe(status === 200 ? 2 : 1);
        expect(store.getSnapshot()).toEqual({ brand: defaultBrand, visualTheme: undefined, themeKey: undefined });
        stop();
      }
    } finally { globalThis.window = originalWindow; }
  });

  test("early focus events share a single follow-up read without resetting the initial deadline", async () => {
    const listeners = new Map();
    const prevWindow = globalThis.window;
    globalThis.window = {
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    };
    try {
      let releaseInitial;
      let calls = 0;
      const signals = [];
      const store = createPresentationStore({
        consoleUrl: undefined,
        fetchAppearance: signal => {
          calls++;
          signals.push(signal);
          if (calls === 1) return new Promise(resolve => { releaseInitial = () => resolve(new Response("down", { status: 503 })); });
          return Promise.resolve(apiResponse({ brand: { name: "Recovered", preset: "ocean" }, visualTheme: null }));
        },
      });
      const stop = store.start();
      // Early focus while initial request is in flight must not abort or restart it.
      listeners.get("focus")();
      expect(calls).toBe(1);
      expect(signals[0].aborted).toBe(false);

      listeners.get("focus")();
      releaseInitial();
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(calls).toBe(2);
      expect(store.getSnapshot().brand).toEqual({ name: "Recovered", preset: "ocean" });
      stop();
    } finally {
      globalThis.window = prevWindow;
    }
  });
});
