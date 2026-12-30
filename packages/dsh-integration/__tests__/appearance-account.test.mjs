import { workbenchReply } from "./workbench-reply.mjs";
import { expect, test } from "bun:test";
import { decorateDocumentTitle } from "../image/appearance/title.mjs";
import { createWorkbenchAccount } from "../image/workbench/account.mjs";

const identity = { name: "成员", email: "member@example.test", organizationName: "研究组" };

test("a plugin title survives presentation refreshes and appearance disposal", () => {
  const document = { title: "DS Bot" };
  const title = decorateDocumentTitle(document);
  title.setSession(undefined);
  title.setPresentation("Dashboard", "Alice", "Mac");
  expect(document.title).toBe("DS Bot");
  document.title = "Next — DeepSeek Harness";
  title.setSession("Next");
  expect(document.title).toBe("Next — Dashboard(Alice@Mac)");
  document.title = "DS Bot (2)";
  title.setPresentation("Team", "Bob", "PC");
  title.dispose();
  expect(document.title).toBe("DS Bot (2)");
});

test("only native titles receive a single normalized brand and account suffix", () => {
  let raw = "需求  分析 — DeepSeek Harness", writes = 0;
  const document = {
    get title() { return raw.replace(/[\t\n\f\r ]+/g, " ").trim(); },
    set title(value) { writes++; raw = value; },
  };
  const title = decorateDocumentTitle(document);
  title.setPresentation("测试  平台", "Li  Yuan\t开发", "办公室  Mac");
  title.setSession("需求  分析");
  title.setPresentation("测试 平台", "Li Yuan 开发", "办公室 Mac");
  expect(document.title).toBe("需求 分析 — 测试 平台(Li Yuan 开发@办公室 Mac)");
  expect(writes).toBe(1);
  title.setPresentation("测试 平台", null);
  expect(document.title).toBe("需求 分析 — 测试 平台");
  title.dispose();
  expect(document.title).toBe("需求 分析 — DeepSeek Harness");
});

test("account reads use only the workbench cookie and project validated public fields", async () => {
  const requests = [];
  const account = createWorkbenchAccount(async (path, options) => {
    requests.push({ path, options });
    return workbenchReply({ ...identity, credential: "must-not-be-retained", workbench: { source: "local", name: "ly-mac", privateKey: "hidden" } });
  });
  await account.refresh();
  expect(account.getSnapshot()).toEqual({ ...identity, workbench: { source: "local", name: "ly-mac" } });
  expect(requests[0].path).toBe("/api/v1/workbench/resources/account");
  expect(requests[0].options).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" });
  expect(requests[0].options.headers).toEqual({ Accept: "application/json" });
  account.dispose();
});

test.each([
  () => new Response(null, { status: 401 }),
  () => new Response(null, { status: 403 }),
  () => new Response(null, { status: 503 }),
  () => new Response("<html>login</html>"),
  () => Response.json(identity),
  () => workbenchReply({ ...identity, name: null }),
  () => { throw new Error("offline"); },
])("a rejected, invalid or failed account refresh clears the old identity", async failure => {
  let read = () => workbenchReply(identity);
  const account = createWorkbenchAccount(async () => read());
  await account.refresh();
  expect(account.getSnapshot()?.name).toBe("成员");
  read = failure;
  await account.refresh();
  expect(account.getSnapshot()).toBeNull();
  account.dispose();
});

test("a replaced or disposed request cannot restore a stale account", async () => {
  const pending = [];
  const account = createWorkbenchAccount((_, options) => new Promise(resolve => pending.push({ resolve, signal: options.signal })));
  const first = account.refresh();
  const second = account.refresh();
  expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve(workbenchReply({ ...identity, name: "新姓名" }));
  await second;
  pending[0].resolve(workbenchReply(identity));
  await first;
  expect(account.getSnapshot()?.name).toBe("新姓名");
  const last = account.refresh();
  account.dispose();
  pending[2].resolve(workbenchReply(identity));
  await last;
  expect(account.getSnapshot()).toBeNull();
});
