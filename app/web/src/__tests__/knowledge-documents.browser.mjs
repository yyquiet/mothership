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
  const button = `[...document.querySelectorAll("button")].find(button =>
    button.textContent.trim() === ${JSON.stringify(name)} && button.getClientRects().length &&
    !button.disabled && !button.classList.contains("ant-btn-loading"))`;
  await browser("wait", "--fn", `Boolean(${button})`);
  await browser("eval", `${button}.scrollIntoView({ block: "center", behavior: "instant" })`);
  await browser("find", "role", "button", "click", "--name", name);
}
async function openRecovery(id) {
  await browser("wait", "--fn", '!document.querySelector(".ant-drawer-content-wrapper[class*=motion], .ant-drawer-content-wrapper[class*=enter]")');
  const selector = `[data-row-key="${id}"] button`;
  await browser("wait", selector);
  await browser("eval", `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center", behavior: "instant" })`);
  await browser("click", selector);
}
const actor = { userId: "writer", email: "writer@example.test", name: "资料管理员",
  permissions: { "knowledge.read": "all", "knowledge.write": "all", "knowledge.publish": "all" } };
const library = { id: "library", name: "测试知识库", upstreamStatus: "ready", enabled: true,
  organizationIds: [], userIds: [], versions: [], source: null };
const createdLibrary = { ...library, id: crypto.randomUUID(), maintenance: true };
const replacement = { id: crypto.randomUUID(), kind: "replace", status: "deleting", targetId: "old", upstreamId: "new", updatedAt: "2026-12-18T08:00:00Z" };
const legacyReplacement = { ...replacement, id: crypto.randomUUID(), status: "uploaded", targetId: "legacy-old", upstreamId: "legacy-new" };
const deletion = { id: crypto.randomUUID(), kind: "delete", status: "unknown", targetId: "second", updatedAt: replacement.updatedAt };
const original = { title: "Original document under review", updatedAt: replacement.updatedAt, stamp: "a".repeat(64) };
const operationPath = `/api/knowledge/${createdLibrary.id}/operations`;
const documents = Array.from({ length: 21 }, (_, index) => ({
  id: String(index), title: "资料编号 " + (index + 1), status: "ready", source: "file", canRetry: false,
}));
const requests = [], uploads = [], creations = [], decisions = [];
const dist = process.env.KNOWLEDGE_WEB_DIST ?? "app/web/dist";
let templateAvailable = true, deletedInWeknora = false;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname === "/health") return Response.json({});
  if (pathname === "/api/me") return success(actor);
  if (pathname === "/api/console-extensions/catalog") return success([]);
  if (pathname === "/api/account-sessions") return success([{ ...actor, id: actor.userId }]);
  if (pathname === "/api/organizations") return success([]);
  if (pathname === "/api/knowledge/service") return success({ configured: true, state: "ready" });
  if (pathname === "/api/knowledge/catalog") return success(templateAvailable
    ? [{ id: "template", name: "配置样例", supported: true, type: "document", configuration: {}, documents: null }]
    : []);
  if (pathname === "/api/knowledge") {
    if (request.method === "GET") return success([library]);
    assert.equal(request.headers.get("X-Mothership-Account"), actor.userId);
    creations.push(await request.json());
    if (creations.length === 1) {
      templateAvailable = false;
      return new Response("Bad Gateway", { status: 502 });
    }
    if (creations.length === 2) return failure(409, "OPERATION_PENDING", "Operation pending");
    if (creations.length === 3) return success(library, { status: 201 });
    if (creations.length === 4) return success(createdLibrary, { status: 201 });
    return failure(422, "KNOWLEDGE_TYPE_UNSUPPORTED", "Unsupported knowledge base");
  }
  if (pathname === "/api/knowledge/library") return success(library);
  if (pathname === "/api/knowledge/" + createdLibrary.id) return success(createdLibrary);
  if (pathname === `/api/knowledge/${createdLibrary.id}/events`) return success([]);
  if (pathname === operationPath) return success([replacement, deletion, legacyReplacement]);
  if (pathname === `${operationPath}/${replacement.id}`) return success({ operation: replacement, revision: 3, original });
  if (pathname === `${operationPath}/${replacement.id}/resolve` && request.method === "POST") {
    decisions.push(await request.json());
    return success({ ...replacement, status: "complete" });
  }
  if (pathname === `${operationPath}/${deletion.id}`) return success({ operation: deletion, revision: 3, original: deletedInWeknora ? null : original });
  if (pathname === `${operationPath}/${deletion.id}/resolve` && request.method === "POST") {
    decisions.push(await request.json());
    return deletedInWeknora ? success({ ...deletion, status: "resolved" })
      : failure(409, "KNOWLEDGE_DELETE_CONFIRMATION_REQUIRED", "Confirm deletion in WeKnora");
  }
  if (pathname === `${operationPath}/${legacyReplacement.id}`) return success({ operation: legacyReplacement, revision: 3, original, deleteHistoryUnconfirmed: true });
  if (pathname === `${operationPath}/${legacyReplacement.id}/resolve` && request.method === "POST") {
    decisions.push(await request.json());
    return success({ ...legacyReplacement, status: "abandoned" });
  }
  if (pathname === "/api/knowledge/library/documents" || pathname === `/api/knowledge/${createdLibrary.id}/documents`) {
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
  const asset = Bun.file(resolve(dist, pathname.startsWith("/assets/") ? pathname.slice(1) : "index.html"));
  return new Response(asset);
} });

try {
  await browser("set", "media", "light", "reduced-motion");
  await browser("set", "viewport", "1440", "900");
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

  await browser("open", server.url.origin + "/knowledge");
  await wait("测试知识库");
  await click("新建知识库");
  await browser("find", "label", "知识库名称", "fill", "待确认的知识库");
  await browser("find", "label", "用途说明", "fill", "保留原始输入");
  await browser("eval", 'document.querySelector(".ant-drawer-open [role=combobox]").focus()');
  await browser("press", "ArrowDown");
  await wait("配置样例");
  await browser("press", "Enter");
  await click("复制配置并创建");
  await wait("接口响应格式错误");
  assert.match(creations[0].requestId, /^[\da-f-]{36}$/i);
  assert.deepEqual(creations[0], { requestId: creations[0].requestId, name: "待确认的知识库", description: "保留原始输入", templateId: "template" });
  await wait(creations[0].requestId);
  await browser("find", "role", "button", "click", "--name", "关闭", "--exact");
  await browser("wait", "--fn", '!document.querySelector(".ant-drawer-open")');
  await browser("set", "viewport", "375", "812");
  await browser("tab", "new", server.url.origin + "/health");
  await browser("eval", 'localStorage.setItem("mothership:language", "en-US")');
  await browser("tab", "close");
  await browser("tab", "t1");
  await browser("wait", "--fn", 'document.documentElement.lang === "en-US" && innerWidth === 375');
  await click("Create knowledge base");
  await wait(creations[0].requestId);
  await wait("Invalid API response (502)");
  await browser("wait", "--fn", 'document.querySelector(".ant-drawer-open input[value=待确认的知识库]")?.disabled');
  await browser("wait", "--fn", 'document.documentElement.scrollWidth <= innerWidth');
  assert.equal(creations.length, 1);
  await click("Retry previous request");
  await wait("Operation pending. Refresh to check the result.");
  await browser("wait", "--fn", '[...document.querySelectorAll("button")].some(b => b.textContent.includes("Allow a new creation request") && b.disabled)');
  await click("Retry previous request");
  await wait("The outcome is unknown. Check the native service before submitting again.");
  await wait(creations[0].requestId);
  await click("Retry previous request");
  await wait("资料编号 20");
  assert.deepEqual(creations, [creations[0], creations[0], creations[0], creations[0]]);

  await click("View operations and recovery");
  await openRecovery(replacement.id);
  await wait(original.title);
  await browser("wait", "--fn", `(() => {
    const modal = document.querySelector(".ant-modal-centered [role=dialog]");
    const abandon = modal?.querySelector('input[type=radio][value=abandon]');
    const rect = modal?.getBoundingClientRect();
    return abandon?.disabled && rect?.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
  })()`);
  await browser("eval", `document.querySelector('.ant-modal-centered input[type=radio][value=verified]').click()`);
  await browser("wait", "--fn", `document.querySelector('.ant-modal-centered input[type=radio][value=verified]')?.checked === true`);
  await browser("eval", `document.querySelector('.ant-modal-centered input[type=checkbox]').click()`);
  const submitVerification = `[...document.querySelectorAll(".ant-modal-centered button")].find(button =>
    button.textContent.trim() === "Submit verification" && !button.disabled)`;
  await browser("wait", "--fn", `Boolean(${submitVerification})`);
  await browser("eval", `${submitVerification}.click()`);
  await browser("wait", "--fn", '!document.querySelector(".ant-modal-centered [role=dialog]")');
  assert.deepEqual(decisions, [{ revision: 3, decision: "verified", upstreamId: "new", originalStamp: original.stamp }]);

  await openRecovery(deletion.id);
  await wait(original.title);
  await wait("Confirm the document was deleted in WeKnora");
  await browser("wait", "--fn", '!document.querySelector(".ant-modal-centered input[value=abandon]")');
  await browser("eval", `document.querySelector('.ant-modal-centered input[type=radio][value=verified]').click()`);
  await browser("eval", `document.querySelector('.ant-modal-centered input[type=checkbox]').click()`);
  await browser("wait", "--fn", `Boolean(${submitVerification})`);
  await browser("eval", `${submitVerification}.click()`);
  await browser("click", ".ant-modal-centered details.ms-failure-details summary");
  await wait("KNOWLEDGE_DELETE_CONFIRMATION_REQUIRED");
  await browser("wait", "--fn", 'document.documentElement.scrollWidth <= innerWidth');

  await browser("tab", "new", server.url.origin + "/health");
  await browser("eval", 'localStorage.setItem("mothership:language", "zh-CN")');
  await browser("tab", "close");
  await browser("tab", "t1");
  await wait("请在 WeKnora 确认目标资料已删除，再提交核实");
  assert.equal(decisions.length, 2);
  deletedInWeknora = true;
  await click("提交核实");
  await browser("wait", "--fn", '!document.querySelector(".ant-modal-centered [role=dialog]")');
  assert.deepEqual(decisions.slice(1), Array.from({ length: 2 }, () => ({ revision: 3, decision: "verified", originalStamp: original.stamp })));

  await openRecovery(legacyReplacement.id);
  await wait("我已在 WeKnora 确认两份资料的删除任务均已结束");
  await wait("保留原件");
  await browser("eval", `document.querySelector('.ant-modal-centered input[type=radio][value=abandon]').click()`);
  await browser("wait", "--fn", `document.querySelector('.ant-modal-centered input[type=radio][value=abandon]')?.checked === true`);
  await browser("tab", "new", server.url.origin + "/health");
  await browser("eval", 'localStorage.setItem("mothership:language", "en-US")');
  await browser("tab", "close");
  await browser("tab", "t1");
  await wait("I verified that the delete tasks for both documents have settled in WeKnora");
  await browser("wait", "--fn", `document.querySelector('.ant-modal-centered input[type=radio][value=abandon]')?.checked === true && !(${submitVerification})`);
  assert.equal(decisions.length, 3);
  await browser("eval", `document.querySelector('.ant-modal-centered input[type=checkbox]').click()`);
  await browser("wait", "--fn", `Boolean(${submitVerification})`);
  await browser("eval", `${submitVerification}.click()`);
  await browser("wait", "--fn", '!document.querySelector(".ant-modal-centered [role=dialog]")');
  assert.deepEqual(decisions[3], { revision: 3, decision: "abandon", deleteTasksSettled: true });

  await browser("open", server.url.origin + "/knowledge");
  await wait("测试知识库");
  await click("Create knowledge base");
  await browser("find", "label", "Knowledge base name", "fill", "Definitive rejection");
  await click("Create library");
  await wait("Only document knowledge bases are supported.");
  await browser("wait", "--fn", 'document.querySelector(".ant-drawer-open input[value=\\"Definitive rejection\\"]")?.disabled === false');
  assert.equal(creations.length, 5);
  assert.notEqual(creations[4].requestId, creations[0].requestId);
  console.log("PASS document pagination, unchanged creation retries, and read-only deletion recovery");
} catch (error) {
  console.error(requests, (await browser("snapshot", "-i")).stdout.slice(-2700));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
