// Run after build:web with bun app/web/src/__tests__/knowledge-documents.browser.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { success, failure, page } from "./api-fixture.ts";

const execute = promisify(execFile);
const session = "knowledge-documents-" + crypto.randomUUID();
const browser = (...args) => execute("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30_000 });
const wait = text => browser("wait", "--text", text);
async function click(name) {
  await browser("wait", "--fn", '!document.querySelector(".ant-drawer-content-wrapper[class*=motion], .ant-drawer-content-wrapper[class*=enter]")');
  await browser("eval", `[...document.querySelectorAll("button")].find(button =>
    button.textContent.trim() === ${JSON.stringify(name)} && button.getClientRects().length)?.scrollIntoView({ block: "center", behavior: "instant" })`);
  await browser("find", "role", "button", "click", "--name", name, "--exact");
}
const actor = { userId: "writer", email: "writer@example.test", name: "资料管理员",
  permissions: { "knowledge.read": "all", "knowledge.write": "all" } };
const library = { id: "library", name: "测试知识库", upstreamStatus: "ready", enabled: true,
  organizationIds: [], userIds: [], versions: [], source: null };
const documents = Array.from({ length: 21 }, (_, index) => ({
  id: String(index), title: "资料编号 " + (index + 1), status: "ready", source: "file", canRetry: false,
}));
const requests = [], uploads = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname === "/health") return Response.json({});
  if (pathname === "/api/me") return success(actor);
  if (pathname === "/api/console-extensions/catalog") return success([]);
  if (pathname === "/api/account-sessions") return success([{ ...actor, id: actor.userId }]);
  if (pathname === "/api/organizations") return success([]);
  if (pathname === "/api/knowledge/service") return success({ configured: true, state: "ready" });
  if (pathname === "/api/knowledge") return success([library]);
  if (pathname === "/api/knowledge/library") return success(library);
  if (pathname === "/api/knowledge/library/documents") {
    assert.equal(request.headers.get("X-Mothership-Account"), actor.userId);
    const number = Number(searchParams.get("page")), size = Number(searchParams.get("pageSize"));
    requests.push([number, size]);
    return page(documents.slice((number - 1) * size, number * size), { page: number, pageSize: size, total: documents.length });
  }
  if (pathname === "/api/knowledge/library/documents/files" && request.method === "POST") {
    assert.equal(request.headers.get("X-Mothership-Account"), actor.userId);
    const form = await request.formData();
    uploads.push({ id: form.get("requestId"), text: await form.get("file").text() });
    // The first upload loses its receipt. A 2xx alone must not mark this file complete.
    if (uploads.length === 1) return Response.json({ accepted: true });
    return success({ id: "new", status: "processing" }, { status: 202 });
  }
  if (pathname.startsWith("/api/")) return failure(404, "NOT_FOUND", "Unexpected API path");
  const asset = Bun.file(resolve("app/web/dist", pathname.startsWith("/assets/") ? pathname.slice(1) : "index.html"));
  return new Response(asset);
} });

try {
  await browser("set", "media", "light", "reduced-motion");
  await browser("open", server.url.origin + "/knowledge");
  await wait("测试知识库");
  await browser("wait", '.knowledge-search input[aria-label="搜索知识库"]');
  await click("管理资料");
  await wait("资料编号 20");
  await browser("eval", 'document.querySelector(".ant-drawer .ant-pagination-item-2 a").click()');
  await wait("资料编号 21");
  assert.deepEqual(requests.slice(0, 2), [[1, 20], [2, 20]]);
  await click("添加资料");
  await wait("选择文件");
  await browser("eval", `(() => {
    const files = new DataTransfer(), input = document.querySelector("#knowledge-files");
    files.items.add(new File(["test text"], "example.txt"));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await click("开始处理");
  await wait("接口响应格式错误");
  // Ant Design can retain a leaving spinner under reduced motion. Check the button's actual loading state.
  await browser("wait", "--fn", '[...document.querySelectorAll("button")].some(b => b.textContent.includes("仅重试失败项") && !b.classList.contains("ant-btn-loading") && !b.disabled)');
  await browser("find", "role", "button", "click", "--name", "仅重试失败项");
  await wait("资料已接收，等待处理结果");
  assert.equal(uploads.length, 2);
  assert.match(uploads[0].id, /^[\da-f-]{36}$/i);
  assert.equal(uploads[0].text, "test text");
  assert.deepEqual(uploads[1], uploads[0]);
  console.log("PASS document pagination, malformed multipart receipt and retry with an unchanged operation ID");
} catch (error) {
  console.error(requests, (await browser("snapshot", "-i")).stdout.slice(-1700));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
