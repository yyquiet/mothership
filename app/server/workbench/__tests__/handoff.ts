import { expect } from "bun:test";

/** Simulate a top-level console form and keep the HttpOnly cookie separate from the page. */
export async function prepareHandoff(base: string, result: { url: string; ticket: string }, origin = "http://localhost") {
  const url = new URL(result.url);
  expect(url.hash).toBe("");
  expect(result.ticket).toMatch(/^[\w-]{32}$/);
  expect(result.url).not.toContain(result.ticket);
  const page = await fetch(base + url.pathname + url.search, {
    method: "POST", headers: { Host: url.host, Origin: origin, "Sec-Fetch-Site": "cross-site" },
    body: new URLSearchParams({ ticket: result.ticket }),
  });
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).not.toContain(result.ticket);
  expect(html).not.toContain("location.hash");
  const cookie = page.headers.get("Set-Cookie")!;
  expect(cookie).toContain("HttpOnly");
  const selector = html.match(/const selector\s*=\s*"([\w-]{32})"/)?.[1];
  expect(selector).toBeDefined();
  return { url, html, input: { method: "POST", headers: { Host: url.host, Origin: url.origin,
    Cookie: cookie.split(";")[0]! }, body: selector! } };
}
