import { Elysia } from "elysia";
import { readReleases, rootPath } from "../services/releases";

function revalidate(request: Request, body: string | Blob, etag: string, contentType: string) {
  const headers = { "Content-Type": contentType, ETag: etag, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
  const matches = request.headers.get("If-None-Match")?.split(",").some(value => {
    const tag = value.trim();
    return tag === "*" || tag === etag || tag === "W/" + etag;
  });
  return matches ? new Response(null, { status: 304, headers }) : new Response(body, { headers });
}

/** Mounts only the published manifest and its named local artifacts, with no generic file server. */
export async function releaseRoutes(configPath: string, platformOrigin: string) {
  const { scripts, managerScripts, manifestText, etag, published, launcher, runtime, dshVersion, catalogDigest } = await readReleases(configPath, platformOrigin);
  const type = "Content-Type";
  const cache = "Cache-Control";
  const path = rootPath + "/v1";
  const plugin = new Elysia({ name: "mothership.local-workbench.releases" })
    .get(path + "/bootstrap.sh", () => new Response(scripts.sh, { headers: { [type]: "text/plain; charset=utf-8", [cache]: "no-cache" } }))
    .get(path + "/bootstrap.ps1", () => new Response(scripts.ps1, { headers: { [type]: "text/plain; charset=utf-8", [cache]: "no-cache" } }))
    .get(path + "/release.json", ({ request }) => revalidate(request, manifestText, etag, "application/json"))
    .get(rootPath + "/releases/:releaseId/:file", ({ request }) => {
      const entry = published.get(new URL(request.url).pathname);
      if (!entry) return new Response(null, { status: 404 });
      const headers = { [type]: "application/octet-stream", ETag: entry.etag, [cache]: "public, max-age=31536000, immutable", "Accept-Ranges": "bytes" };
      if (request.headers.get("If-None-Match") === entry.etag) return new Response(null, { status: 304, headers });
      const range = request.headers.get("Range");
      if (!range) return new Response(entry.file, { headers });
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      const size = entry.file.size;
      const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2] ?? 0));
      const end = !match?.[1] || !match[2] ? size - 1 : Math.min(size - 1, Number(match[2]));
      if (!match || start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      return new Response(entry.file.slice(start, end + 1), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}` } });
    });
  for (const script of managerScripts) {
    plugin.get(path + "/" + script.name, ({ request }) => revalidate(request, script.body, script.etag, "text/plain; charset=utf-8"));
  }
  return { plugin, launcher, runtime, dshVersion, catalogDigest };
}
