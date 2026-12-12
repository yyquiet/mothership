import { expect, test } from "bun:test";
import { createServer } from "vite";
import config from "../../vite.config";

test("the Vite API proxy sends the connected client IP, overriding untrusted forwarding headers", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      return Response.json({
        forwarded: request.headers.get("x-forwarded-for"),
        real: request.headers.get("x-real-ip"),
        origin: request.headers.get("origin"),
      });
    },
  });
  const api = config.server!.proxy!["/api"];
  const target = upstream.url.origin;
  const vite = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
    server: {
      host: "127.0.0.1", port: 0, hmr: false, watch: null,
      proxy: { "/api": typeof api === "string" ? target : { ...api, target } },
    },
  });
  try {
    await vite.listen();
    const origin = vite.resolvedUrls!.local[0]!.replace(/\/$/, "");
    for (const spoofed of [false, true]) {
      const response = await fetch(origin + "/api/auth/sign-in/email", {
        method: "POST", body: "{}",
        headers: { origin, ...(spoofed && {
          "X-Forwarded-For": "192.0.2.1, 192.0.2.2", "X-Real-IP": "192.0.2.3",
        }) },
      });
      expect(await response.json()).toEqual({ forwarded: "127.0.0.1", real: "127.0.0.1", origin });
    }
  } finally {
    await vite.close();
    await upstream.stop(true);
  }
});
