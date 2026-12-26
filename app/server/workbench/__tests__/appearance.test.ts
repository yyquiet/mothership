import { expect, spyOn, test } from "bun:test";
import type { ThemeContribution } from "@mothership/console-sdk";
import { dshManagedAppearancePath, dshWorkbenchAppearancePath } from "@mothership/dsh-integration/contracts";
import { defaultBrand } from "@mothership/ui/brand";
import { colors, darkColors } from "@mothership/ui/theme";
import { serveWorkbenchAppearance } from "../appearance";
import { createWorkbench } from "../gateway";

const userId = "10000000-0000-4000-8000-000000000001";
const organizationId = "10000000-0000-4000-8000-000000000002";
const workspaceId = "10000000-0000-4000-8000-000000000003";
const consoleOrigin = "http://console.invalid";
const workspaceOrigin = `http://${workspaceId}.workspace.invalid`;
const selected: ThemeContribution = {
  themeApiVersion: 1,
  light: { ...colors, link: "#112233" },
  dark: { ...darkColors, link: "#ddeeff" },
  metrics: { font: "serif", fontSize: 14, headingSize: 24, controlHeight: 38, radius: 9, cardRadius: 16, selectionRadius: 8, spacing: 8 },
  targets: { login: true, workbench: true },
};

const modern = new URL(dshManagedAppearancePath, consoleOrigin).searchParams;
function projection(theme: ThemeContribution & { themeKey?: string }) {
  return serveWorkbenchAppearance(modern, userId, { workbenchAppearance: async () => ({ brand: defaultBrand, theme }) });
}

test("theme identity is optional and absent on invalid projections", async () => {
  const response = await projection(selected);
  const result = await response.json();
  expect(result.visualTheme.font).toBe("serif");
  expect(result).not.toHaveProperty("themeKey");
  const invalid = await projection({
    ...selected, themeKey: "published", light: { ...selected.light, brand: "invalid" },
  });
  expect(await invalid.json()).toEqual({ brand: defaultBrand, visualTheme: null });
});

test("managed appearance projects only native visuals and preserves deployment branding", async () => {
  expect(dshManagedAppearancePath).toBe(dshWorkbenchAppearancePath + "?visualTheme=1");
  const brand = { name: "Acme", loginHeading: "Welcome", loginCopy: "Sign in to Acme" };
  const scene = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
  const theme = { ...selected, themeKey: "published", assets: { scene, model: scene, agentEmblem: scene } };
  const response = await serveWorkbenchAppearance(modern, userId, {
    workbenchAppearance: async () => ({ brand, theme }),
  });
  expect(await response.json()).toEqual({
    brand, themeKey: "published",
    visualTheme: { themeApiVersion: 1, light: selected.light, dark: selected.dark, font: "serif", scene },
  });
});

test("only a fresh managed scene projection with an unambiguous matching digest can omit the image", async () => {
  const digest = "a".repeat(64);
  const scene = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
  const theme = { ...selected, themeKey: "published", digest, assets: { scene } };
  let active = true;
  let reads = 0;
  const read = async (query: string) => (await serveWorkbenchAppearance(new URLSearchParams(query), userId, {
    appearance: () => defaultBrand,
    workbenchAppearance: async () => {
      reads++;
      return { brand: defaultBrand, theme: active ? theme : null };
    },
  })).json();
  expect(await read("digest=" + digest)).toEqual(defaultBrand);
  const match = "visualTheme=1&digest=" + digest;
  for (const query of ["visualTheme=1", match + "&digest=" + digest, "visualTheme=1&digest=invalid"]) {
    expect(await read(query)).toMatchObject({ visualTheme: { scene }, digest });
  }
  expect(await read(match)).toEqual({ brand: defaultBrand, themeKey: "published", digest, visualTheme: null, unchanged: true });
  theme.digest = "b".repeat(64);
  expect(await read(match)).toMatchObject({ digest: theme.digest, visualTheme: { scene } });
  active = false;
  expect(await read(match)).toEqual({ brand: defaultBrand, visualTheme: null });
  expect(reads).toBe(6);
});

test("unknown, repeated and missing theme declarations stay brand-only and skip account storage", async () => {
  for (const raw of ["", "visualTheme", "visualTheme=2", "visualTheme=1&visualTheme=1", "visualTheme=1&visualTheme=2"]) {
    const query = new URLSearchParams(raw);
    let reads = 0;
    const response = await serveWorkbenchAppearance(query, userId, {
      appearance: () => defaultBrand,
      workbenchAppearance: async () => { reads++; return { brand: null, theme: selected }; },
    });
    expect(await response.json()).toEqual(defaultBrand);
    expect(reads).toBe(0);
  }
});

test("a failed brand or stalled managed read cannot consume the client deadline", async () => {
  const legacy = await serveWorkbenchAppearance(new URLSearchParams(), userId, { appearance: () => { throw Error("offline"); } });
  expect(await legacy.json()).toBeNull();
  const slow = await serveWorkbenchAppearance(modern, userId, { workbenchAppearance: () => new Promise(() => {}) });
  expect(await slow.json()).toEqual({ brand: null, visualTheme: null });
});

test("managed appearance uses the original handoff identity, not browser hints", async () => {
  type Options = Parameters<typeof createWorkbench>[0];
  type Actor = NonNullable<Awaited<ReturnType<Options["identity"]["actor"]>>>;
  type Target = NonNullable<Awaited<ReturnType<NonNullable<Options["workspaces"]>["ownedTarget"]>>>;
  let signedIn = true;
  let revokeDuringRead = false;
  let failTheme = false;
  let selectedTheme = selected;
  const users: string[] = [];
  const workbench = createWorkbench({
    identity: { actor: async headers => signedIn && headers.get("cookie") === "platform=original" ? { userId } as Actor : null },
    workspaces: {
      ownedTarget: async () => ({ instanceId: "instance", memberId: "member", providerId: "provider" }) as Target,
      adminTarget: async () => { throw new Error("Unexpected admin lookup"); },
    },
    cluster: { url: new URL("http://cluster.invalid"), key: "fixture" },
    platformOrigin: new URL(consoleOrigin), domain: "workspace.invalid", port: 0, secure: false, relaySecret: "fixture",
    appearance: () => defaultBrand,
    workbenchAppearance: async originalUserId => {
      users.push(originalUserId);
      if (revokeDuringRead) signedIn = false;
      return { brand: defaultBrand, theme: failTheme ? null : { ...selectedTheme, themeKey: "selected" } };
    },
  });
  let browserFetch!: (request: Request) => Promise<Response>;
  const serve = spyOn(Bun, "serve").mockImplementation(options => {
    const handler = (options as unknown as { fetch(request: Request, server: object): Promise<Response> }).fetch;
    browserFetch = request => handler(request, {});
    return { port: 0, stop: async () => {} } as unknown as ReturnType<typeof Bun.serve>;
  });
  const ready = spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  const browser = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", new URL(workspaceOrigin).host);
    return browserFetch(new Request(workspaceOrigin + path, { ...init, headers }));
  };
  const capable = `${dshManagedAppearancePath}&userId=spoofed&themeKey=spoofed`;
  let gateway: ReturnType<typeof workbench.start> | undefined;
  try {
    gateway = workbench.start({ hostname: "127.0.0.1", port: 0 });
    expect((await browser(capable, { headers: { cookie: "platform=original" } })).status).toBe(401);
    expect(users).toEqual([]);

    const connect = await workbench.plugin.handle(new Request(`${consoleOrigin}/api/organizations/${organizationId}/sandboxes/${workspaceId}/connect`, {
      method: "POST", headers: { cookie: "platform=original" },
    }));
    expect(connect.status).toBe(200);
    const { ticket } = await connect.json() as { ticket: string };
    const handoff = await browser("/_handoff", {
      method: "POST", body: "ticket=" + ticket,
      headers: { origin: consoleOrigin, "content-type": "application/x-www-form-urlencoded", "content-length": "39" },
    });
    const proof = handoff.headers.getSetCookie()[0]!.split(";")[0]!;
    const selector = proof.slice("mothership-handoff-".length, proof.indexOf("="));
    const redeem = await browser("/_handoff", {
      method: "POST", body: selector,
      headers: { origin: workspaceOrigin, cookie: proof, "content-length": "32" },
    });
    expect(redeem.status).toBe(204);
    const cookie = redeem.headers.getSetCookie()[0]!.split(";")[0]!;
    expect((await (await browser(dshWorkbenchAppearancePath, { headers: { cookie } })).json()).data).toEqual(defaultBrand);
    expect(users).toEqual([]);
    const access = { headers: { cookie } };

    const managed = await browser(capable, access);
    expect(managed.headers.get("cache-control")).toBe("no-store");
    const { data, requestId } = await managed.json();
    expect(requestId).toBeTruthy();
    expect(requestId).toBe(managed.headers.get("X-Request-Id"));
    expect(data).toEqual({
      brand: defaultBrand, themeKey: "selected",
      visualTheme: { themeApiVersion: 1, light: selected.light, dark: selected.dark, font: "serif" },
    });
    expect(users).toEqual([userId]);

    selectedTheme = { ...selected, targets: { login: true, workbench: false } };
    expect((await (await browser(capable, access)).json()).data).toEqual({ brand: defaultBrand, visualTheme: null });
    failTheme = true;
    expect((await (await browser(capable, access)).json()).data).toEqual({ brand: defaultBrand, visualTheme: null });

    failTheme = false;
    revokeDuringRead = true;
    selectedTheme = selected;
    expect((await browser(capable, access)).status).toBe(401);
    expect(users).toEqual([userId, userId, userId, userId]);
  } finally {
    await gateway?.stop();
    ready.mockRestore();
    serve.mockRestore();
  }
});
