// Run after build:web. Exercise a partial inspection, partial commit and retry on the real drawer.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { success, failure } from "./api-fixture.ts";

const run = promisify(execFile);
const session = "skill-errors-" + crypto.randomUUID();
const browser = async (...args) => (await run("agent-browser", ["--session", session, ...args], { timeout: 30000 })).stdout.trim();
const wait = expression => browser("wait", "--fn", expression);
const see = text => wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
async function click(label) {
  await see(label);
  await wait("!document.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)");
  await browser("find", "role", "button", "click", "--name", label, "--exact");
}
const permissions = { "skill.read": "all", "skill.write": "all" };
const actor = { userId: "operator", name: "Ada", email: "ada@example.test", permissions, platformRoles: [] };
const submissions = [];
const traces = [];
let limitTrace;
const imports = [];
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (request.method !== "GET") submissions.push(path);
  if (path === "/health") return Response.json({});
  if (path === "/api/me") return success(actor);
  if (path === "/api/account-sessions") return success([{ ...actor, id: "session" }]);
  if (path === "/api/organizations") return success([{ id: "org", name: "Example", memberId: "member", active: true, permissions }]);
  if (path === "/api/console-extensions/appearance") return success(null);
  if (path === "/api/console-extensions/catalog" || path === "/api/skills") return success([]);
  if (path === "/api/skills/inspect" || path === "/api/skills/import") {
    if (!limitTrace && path.endsWith("inspect")) {
      const rejected = failure(413, "SKILL_BATCH_LIMIT", "Batch limit", { params: { limit: 27 } });
      limitTrace = rejected.headers.get("X-Request-Id");
      return rejected;
    }
    const ids = path.endsWith("import") ? (await request.json()).selections.map(item => item.id) : [];
    if (ids.length) imports.push(ids);
    const response = path.endsWith("inspect") ? success({ uploadId: "inspection",
      packages: ["first", "second"].map(id => ({ id, name: id, manifest: { files: ["SKILL.md"], totalBytes: 17 },
        unchanged: false, existing: null, diff: { added: ["SKILL.md"], changed: [], removed: [] } })),
      failures: [{ name: "oversize", code: "SKILL_FILE_SIZE_LIMIT", error: "安全原文", details: { params: { maxBytes: 7340032, lng: "zh-CN" } } }],
    }) : success({ results: ids.map(id =>
      id === "first" ? { id, status: "created", resourceId: id } : { id, status: "failed", error: "保存失败", code: "SKILL_IMPORT_FAILED" }) });
    traces.push(response.headers.get("X-Request-Id"));
    return response;
  }
  if (path.startsWith("/api/")) return new Response(null, { status: 404 });
  return new Response(Bun.file(resolve("app/web/dist", path.startsWith("/assets/") ? path.slice(1) : "index.html")));
} });
async function change(code) {
  await browser("tab", "new", server.url.origin + "/health");
  await browser("eval", `localStorage.setItem("mothership:language", "${code}")`);
  await browser("tab", "close");
  await browser("tab", "t1");
  await wait(`document.documentElement.lang === "${code}"`);
  await wait("document.documentElement.scrollWidth <= innerWidth");
}
try {
  await browser("set", "viewport", "1440", "900");
  await browser("open", server.url.origin + "/health");
  await browser("eval", "localStorage.setItem('mothership:language','en-US')");
  await browser("open", server.url.origin + "/skills");
  await click("Upload Skill");
  await browser("wait", ".skill-dropzone");
  await browser("eval", `(() => {
    const input = document.querySelector("input[accept*=zip]");
    const dt = new DataTransfer();
    dt.items.add(new File(["fixture"], "sample.zip"));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await click("Upload and check");
  await see("You can upload up to 27 skills at a time.");
  await browser("click", "details.ms-failure-details summary");
  await see(limitTrace);
  await change("zh-CN");
  await see("一次最多上传 27 个 Skill");
  await see(limitTrace);
  await change("en-US");
  assert.deepEqual(submissions, ["/api/skills/inspect"]);
  await click("Upload and check");
  await see("Each file can be up to 7 MiB.");
  await browser("eval", "document.querySelector('details.ms-failure-details summary').scrollIntoView({block:'center', inline:'center', behavior:'instant'})");
  await browser("click", "details.ms-failure-details summary");
  await see(traces[0]);
  await browser("set", "viewport", "375", "812");
  await change("zh-CN");
  await see("单个文件最多 7 MiB");
  await see(traces[0]);
  await change("en-US");
  await click("Import selected as drafts (2)");
  await see("Skill import failed. Try again.");
  await browser("eval", "document.querySelector('details.ms-failure-details summary').scrollIntoView({block:'center', inline:'center', behavior:'instant'})");
  await browser("click", "details.ms-failure-details summary");
  await see(traces[1]);
  await change("zh-CN");
  await see("Skill 导入失败，请重试");
  await change("en-US");
  await click("Retry failed items only");
  await wait("!document.querySelector('details.ms-failure-details')?.textContent.includes(" + JSON.stringify(traces[1]) + ")");
  assert.equal(traces.length, 3);
  await wait("document.querySelector('details.ms-failure-details')?.textContent.includes(" + JSON.stringify(traces[2]) + ")");
  await see("first");
  assert.deepEqual(submissions, ["/api/skills/inspect", "/api/skills/inspect", "/api/skills/import", "/api/skills/import"]);
  assert.equal(new Set(traces).size, 3);
  assert.deepEqual(imports, [["first", "second"], ["second"]]);
  console.log("Skill partial failures, live translations and retry traces passed.");
} catch (error) {
  console.error(submissions, await browser("get", "text", "body").then(text => text.slice(-500)));
  throw error;
} finally {
  await browser("close").catch(() => {});
  server.stop(true);
}
