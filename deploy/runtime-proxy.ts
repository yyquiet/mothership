/** Exposes only authenticated runtime APIs on the sandbox node's private network. */
const upstream = new URL(process.env.RUNTIME_UPSTREAM!);
Bun.serve({ hostname: "0.0.0.0", port: 3002, idleTimeout: 255, async fetch(request) {
  const url = new URL(request.url);
  if (url.pathname === "/health") return Response.json({ ok: true });
  if (!url.pathname.startsWith("/api/runtime/")) return new Response(null, { status: 404 });
  const headers = new Headers(request.headers);
  headers.delete("host");
  try {
    return await fetch(new URL(url.pathname + url.search, upstream), {
      method: request.method, headers, body: request.body, redirect: "manual", signal: request.signal,
    });
  } catch {
    return Response.json({ error: "Runtime service unavailable" }, { status: 502 });
  }
}});
