import { expect, test } from "bun:test";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createMarketState } from "../image/plugins/state.mjs";

const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const react = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
let snapshot;
const serverReact = { ...react, useSyncExternalStore: () => snapshot };
function component(file, renderer = serverReact, globals = {}) {
  const output = buildSync({
    entryPoints: [fileURLToPath(new URL("../image/plugins/views/" + file + ".mjs", import.meta.url))],
    bundle: true,
    format: "cjs",
    platform: "node",
    external: ["react"],
    write: false,
  });
  const module = { exports: {} };
  // Intranet HTTP exposes getRandomValues but may omit randomUUID.
  new Function("require", "module", "exports", "crypto", ...Object.keys(globals), output.outputFiles[0].text)(
    (id) => (id === "react" ? renderer : require(id)),
    module,
    module.exports,
    { getRandomValues: crypto.getRandomValues.bind(crypto) },
    ...Object.values(globals),
  );
  return module.exports;
}
// 隔离组件的时钟和浏览器事件，不修改并行测试使用的全局对象。
function restartPrompt(read) {
  let pending, prompt, changed, dispose, generation = 1;
  const { PluginRestartPrompt } = component("restart", {
    ...serverReact,
    useRef: current => ({ current }),
    useState: () => [null, update => { prompt = update(prompt); }],
    useEffect: effect => { dispose = effect(); },
  }, {
    document: Object.assign(new EventTarget(), { querySelector: () => null }),
    window: new EventTarget(), navigator: { onLine: true },
    setTimeout: (run, delay) => { pending = { run, delay }; return pending; },
    clearTimeout: timer => { if (pending === timer) pending = undefined; },
  });
  PluginRestartPrompt({
    connection: { generation: { getSnapshot: () => ({ id: generation }), subscribe: () => () => {} } },
    remote: { $on: (_, handler) => { changed = handler; return () => {}; } },
    api: { installed: async () => [], currentBinding: () => "binding" },
    actions: { pendingRestarts: read },
  });
  return {
    changed, dispose,
    reconnect() { generation++; },
    close() { prompt = null; },
    get prompt() { return prompt; },
    get delay() { return pending?.delay; },
    async tick() {
      const { run } = pending;
      pending = undefined;
      await run();
    },
  };
}

test("网络中断、超时和服务端失败后无需新事件即可提示，旧确认不接受新版", async () => {
  const errors = [{ transport: true }, new DOMException("timeout", "TimeoutError"), { error: "runtime-unavailable", status: 503 }];
  let operations = [{ id: "old" }];
  const view = restartPrompt(async () => {
    if (errors.length) throw errors.shift();
    return operations;
  });
  for (const delay of [1000, 2000, 4000]) {
    await view.tick();
    expect(view.delay).toBe(delay);
    expect(view.prompt).toBeUndefined();
  }
  await view.tick();
  operations = [{ id: "new" }];
  expect(await view.prompt.verifyPlugins(new AbortController().signal)).toBe(false);
  view.close();
  await view.tick();
  expect(view.prompt.target.plugins).toEqual(operations);
  expect(view.delay).toBeUndefined();
  view.dispose();
});

test.each(["断网", "连接切换"])("确认复核时%s，原确认失效，关闭错误后仍能确认同一待办", async scenario => {
  const operations = [{ id: "same" }];
  let reads = 0;
  const view = restartPrompt(async () => {
    if (++reads === 2) {
      if (scenario === "断网") throw new TypeError("offline");
      view.reconnect();
    }
    return operations;
  });
  await view.tick();
  const { signal } = new AbortController();
  const verification = view.prompt.verifyPlugins(signal);
  if (scenario === "断网") await expect(verification).rejects.toThrow("offline");
  else expect(await verification).toBe(false);
  view.close();
  await view.tick();
  expect(view.prompt.target.plugins).toEqual(operations);
  expect(await view.prompt.verifyPlugins(signal)).toBe(true);
  view.dispose();
});

test("主动取消不会因后续同一批待办的变更通知再次提示", async () => {
  const view = restartPrompt(async () => [{ id: "cancelled" }]);
  await view.tick();
  expect(view.prompt.target.plugins).toEqual([{ id: "cancelled" }]);
  view.close();
  view.changed();
  await view.tick();
  expect(view.prompt).toBeNull();
  view.dispose();
});

test("两项待办解除一项后只重新询问剩余项，取消不重复弹窗", async () => {
  const a = { id: "a", name: "A" }, b = { id: "b", name: "B" };
  let active = [a, b];
  const view = restartPrompt(async () => active);
  const { signal } = new AbortController();
  await view.tick();
  expect(view.prompt.target.plugins).toEqual([a, b]);
  active = [b];
  expect(await view.prompt.verifyPlugins(signal)).toBe(false);
  view.close();
  await view.tick();
  expect(view.prompt.target.plugins).toEqual([b]);
  expect(await view.prompt.verifyPlugins(signal)).toBe(true);
  view.close();
  view.changed();
  await view.tick();
  expect(view.prompt).toBeNull();
  view.dispose();
});

test("确认时新增插件也要重新询问，顺序变化不影响确认，全部解除不再弹窗", async () => {
  const a = { id: "a" }, b = { id: "b" };
  let active = [a];
  const view = restartPrompt(async () => active);
  const { signal } = new AbortController();
  await view.tick();
  active = [a, b];
  expect(await view.prompt.verifyPlugins(signal)).toBe(false);
  view.close();
  await view.tick();
  active = [b, a];
  expect(await view.prompt.verifyPlugins(signal)).toBe(true);
  active = [];
  expect(await view.prompt.verifyPlugins(signal)).toBe(false);
  expect(view.delay).toBeUndefined();
  view.dispose();
});

test("提示重试有上限，新事件恢复检查，鉴权拒绝和卸载不再重试", async () => {
  let error = new TypeError("offline");
  const view = restartPrompt(async () => { throw error; });
  for (let i = 0; i < 4; i++) await view.tick();
  expect(view.delay).toBeUndefined();
  for (const status of [401, 403]) {
    error = { status };
    view.changed();
    await view.tick();
    expect(view.delay).toBeUndefined();
  }
  error = { status: 503 };
  view.changed();
  await view.tick();
  expect(view.delay).toBe(1000);
  view.dispose();
  expect(view.delay).toBeUndefined();
});

const { InstalledActions } = component("installed");
const { Catalog } = component("catalog");
const { InstallConfirm, InstallFacts, installVersion } = component("confirm");
const resourceId = "resource",
  versionId = "current";
const row = {
  resourceId,
  versionId,
  name: "插件",
  packageName: "weekly",
  packageVersion: "1.2.0",
  definition: {
    sha256: "a".repeat(64),
    description: "周报",
    dshRange: "0.2.2-rc.5",
    bundledDependencies: [{ name: "offline-dep", version: "2.4.1" }],
  },
};
const other = { ...row, resourceId: "other", versionId: "other-version" };
const receipt = { source: "host", resourceId, versionId: "old", observed: "running", policy: "denied" };
const history = [{ resourceId, versionId: "old", packageVersion: "1.0.7" }];
const render = (c, p) => renderToStaticMarkup(react.createElement(c, p));
const ledger = (snap) => {
  snapshot = snap;
  return render(InstalledActions, {
    subject: { pkg: { name: "weekly" } },
    connection: {},
    actions: { Controls: () => "管理控件", Continue: ({ installation }) => "核对原操作 " + installation.operationId },
  });
};

function catalogInventory(items, receipts = [], status = "ready", observationStatus) {
  const listing = { rows: [row, { ...other, packageName: "composed-root" }], receipts };
  snapshot = { list: { status: "ready", data: listing }, inventory: { status, data: { listing, items } } };
  if (observationStatus) snapshot.observations = { status: observationStatus };
  return render(Catalog, { api: {}, connection: {}, actions: { install() {} } });
}

test("intranet HTTP can render install and update confirmations without crypto.randomUUID", () => {
  expect(render(InstallConfirm, { row, snapshot: {} })).toContain("确认安装");
  expect(render(InstallConfirm, { row, snapshot: {}, installed: receipt, versions: history })).toContain("确认更新");
});

test("catalog uses local presence without any enterprise record and never infers a composed root from its components", () => {
  const html = catalogInventory([{ packageName: row.packageName, packageVersion: "1.3.0", observed: "running", enabled: true, running: true }]);
  expect(html).toContain("本地 v1.3.0 · 运行中");
  expect(html).toContain("已安装");
  expect(html).toContain("未安装");
  expect(html).toContain("请在“已安装”中管理此插件");
  expect(html).not.toContain("有新版本");
  expect(html.match(/>安装<\/button>/g)?.length).toBe(1);
});

test("个人同名包运行时仍显示企业安装失败及冲突原因，不提供企业管理操作", () => {
  const local = { packageName: row.packageName, packageVersion: row.packageVersion, nativeIdentity: "personal", observed: "running", enabled: true };
  const failure = { ...receipt, versionId: null, ownership: "unmatched", forceInstall: true, policy: "allowed", phase: "failed", reason: "personal-conflict" };
  const html = catalogInventory([local], [failure]);
  expect(html).toContain("安装失败");
  expect(html).toContain("同名插件属于个人安装，无法替换。");
  expect(html).toContain("本地 v1.2.0 · 运行中");
  expect(html).not.toContain("已安装");
  expect(html).not.toContain("卸载插件");
  expect(html).not.toContain("升级到");
});

test("stale enterprise receipts cannot mark a locally removed plugin installed", () => {
  const html = catalogInventory([], [receipt]);
  expect(html).toContain("未安装");
  expect(html).not.toContain("运行中");
  expect(html).not.toContain("有新版本");
});

test("same-name same-version native reinstallation cannot inherit an old enterprise update action", () => {
  const installed = { ...receipt, packageName: row.packageName, packageVersion: "1.0.0", nativeIdentity: "old-link" };
  const html = catalogInventory([{ packageName: row.packageName, packageVersion: "1.0.0", nativeIdentity: "replacement-link", observed: "running", enabled: true, running: true }], [installed]);
  expect(html).toContain("已安装");
  expect(html).not.toContain("有新版本");
  expect(html).not.toContain(">更新</button>");
});

test("unavailable native inventory is distinguished from confirmed absence and blocks install", () => {
  const html = catalogInventory([], [receipt], "error");
  expect(html).toContain("暂时无法读取本地安装状态");
  expect(html).not.toContain("未安装");
  expect(html).not.toContain(">安装</button>");
});

test("native managed detail explains disabled but still active components", () => {
  const html = ledger({ list: { status: "ready", data: { ...receipt, policy: "allowed", observed: "unknown", nativeEnabled: false, running: true } } });
  expect(html).toContain("已关闭，组件仍在运行");
  expect(html).not.toContain("· 未知");
});

test("native detail exposes one compact enterprise tag with structured popover information and no duplicate toggle", () => {
  const html = ledger({ list: { status: "ready", data: { ...receipt, policy: "allowed", observed: "running", nativeEnabled: true } } });
  expect(html).toContain('popover="auto"');
  expect(html).toContain('aria-label="企业插件信息"');
  expect(html).toContain("企业插件</button>");
  expect(html).toContain("<dt>平台授权</dt>");
  expect(html).toContain("<dt>插件开关</dt>");
  expect(html).toContain("<dt>组件状态</dt>");
  expect(html).not.toContain("管理控件");
  expect(html).not.toContain("开启企业插件");
  expect(html).not.toContain("关闭企业插件");
});

test("the compact enterprise panel retains an interrupted native operation's original recovery identity", () => {
  const html = ledger({ list: { status: "ready", data: { ...receipt, policy: "allowed", phase: "uncertain", operationId: "original-operation" } } });
  expect(html).toContain("核对原操作 original-operation");
  expect(html).not.toContain("管理控件");
});

test("shared live components explain the other Bundle without describing the disabled root as broken", () => {
  const html = ledger({ list: { status: "ready", data: { ...receipt, policy: "allowed", observed: "unknown", nativeEnabled: false, running: true, runningVia: ["@ly/workspace-file-plus"] } } });
  expect(html).toContain("本插件已关闭 · 组件由其他插件使用中");
  expect(html).toContain("<dt>组件使用方</dt>");
  expect(html).toContain("@ly/workspace-file-plus");
  expect(html).not.toContain("待确认");
});

for (const status of [401, 403, 404])
  test("confirmation recheck " + status + " fences the Host and clears the affected content", async () => {
    const state = createMarketState();
    await state.read("list", async () => ({ rows: [row, other], receipts: [] }));
    await state.read("detail", async () => row);
    let calls = 0;
    await expect(
      installVersion({
        state,
        row,
        api: {
          version: async () => {
            throw { status };
          },
        },
        actions: { install: () => calls++ },
        operationId: "operation",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ status });
    expect(calls).toBe(0);
    if (status === 404) {
      expect(state.getSnapshot().list.data.rows).toEqual([other]);
      expect(state.getSnapshot().detail?.data).toBeUndefined();
    } else expect(state.getSnapshot()).toEqual({ denied: true });
  });
test("native details never claim enterprise ownership before it is confirmed", () => {
  for (const snap of [{}, { denied: true }, { list: { status: "loading" } },
    { list: { status: "error" } }, { list: { status: "unavailable" } },
    { list: { status: "ready", data: null } }, { list: { status: "ready", data: undefined } }])
    expect(ledger(snap)).toBe("");
  expect(ledger({ list: { status: "ready", data: receipt } })).toContain("企业插件</button>");
});

test("confirmed enterprise ownership retains read recovery during background failures", () => {
  for (const status of ["error", "unavailable"]) {
    const html = ledger({ list: { status, retryBackground: true } });
    expect(html).toContain("重试");
    expect(html).toContain("企业管理状态");
    expect(html).not.toContain("管理控件");
  }
  expect(ledger({ list: { status: "loading", retryBackground: true } })).toContain("企业插件</button>");
});
test.each([
  ["running", "运行中"],
  ["restart-required", "需要重启"],
  ["disabled", "已停用"],
])("catalog and native detail show the observation %s independently of revocation", (observed, label) => {
  const installation = { ...receipt, observed, nativeIdentity: "same-native-link", packageName: row.packageName, packageVersion: "1.0.7" };
  const native = ledger({ list: { status: "ready", data: installation } });
  const listing = { rows: [row], receipts: [installation] };
  snapshot = { list: { status: "ready", data: listing }, inventory: { status: "ready", data: { listing, items: [{ nativeIdentity: "same-native-link", packageName: row.packageName, packageVersion: "1.0.7", observed, enabled: observed !== "disabled", running: observed !== "disabled" }] } } };
  for (const html of [native, render(Catalog, { api: {}, connection: {} })]) {
    expect(html).toContain("平台已撤权");
    expect(html).toContain(label);
    if (observed !== "disabled") expect(html).not.toContain("已停用");
  }
  expect(native).not.toContain("管理控件");
});
test("confirmation discloses the fixed package, organization scope, offline dependency and update recovery condition", () => {
  const first = render(InstallFacts, { row, installed: null });
  for (const text of ["当前工作台组织", "企业审核", "weekly", "offline-dep", "2.4.1", "1.2.0"])
    expect(first).toContain(text);
  const update = render(InstallFacts, { row, installed: receipt, versions: history });
  for (const text of ["v1.0.7", "v1.2.0", "保留配置", "旧版仍获授权"]) expect(update).toContain(text);
  const unknown = render(InstallFacts, { row, installed: { ...receipt, versionId: "unmatched" }, versions: history });
  expect(unknown).toContain("旧版本未知");
  expect(unknown).not.toContain("v1.0.7");
});

test("a rejected pair leaves an unrelated resolved detail intact", async () => {
  const state = createMarketState();
  await state.read("list", async () => ({ rows: [row, other], receipts: [] }));
  await state.read("detail", async () => other);
  state.removeCatalogVersion(row);
  expect(state.getSnapshot().detail?.data).toEqual(other);
});

test("a malformed ledger result cannot identify an enterprise plugin", () => {
  const html = ledger({ list: { status: "ready", data: undefined } });
  expect(html).toBe("");
});

test("a recovery checkpoint shows the observed state and resumes only the original bound operation", async () => {
  const { resultText, createInstallActions } = component("../install-actions");
  const pending = {
    observed: "restart-required",
    recovering: true,
    running: true,
    resourceId: row.resourceId,
    operationId: crypto.randomUUID(),
  };
  expect(resultText(pending)).toContain("恢复旧版本");
  expect(resultText(pending)).toContain("仍在运行");
  expect(resultText({ ...pending, running: false })).toContain("尚未运行");
  let request;
  const actions = createInstallActions(
    {
      rpc: {
        call: async (path, method, args) => {
          request = { path, remote: method, ...args.args.input };
          return { ok: true, value: { ok: pending } };
        },
      },
    },
    { currentBinding: () => "original-handoff" },
  );
  expect(await actions.resume(pending)).toEqual(pending);
  expect(request).toEqual({
    path: "/api",
    remote: "mothershipPluginInstall/invoke",
    resourceId: pending.resourceId,
    operationId: pending.operationId,
    binding: "original-handoff",
    method: "resume",
  });
});

test("reopening managed details during recovery offers reconciliation for the original operation", () => {
  const { createInstallActions } = component("../install-actions");
  const { Controls } = createInstallActions({}, {});
  const detail = render(Controls, {
    installation: { ...receipt, recovering: true, phase: "restoring", userEnabled: true },
  });
  expect(detail).toContain("核对重启结果");
  expect(detail).not.toContain("关闭企业插件");
});
test("restored eligibility offers explicit enable and revocation waiting for restart describes active code", () => {
  const { resultText, createInstallActions } = component("../install-actions");
  const { Controls } = createInstallActions({}, {});
  const installation = {
    ...receipt,
    userEnabled: true,
    observed: "disabled",
    policy: "allowed",
    manualEnableRequired: true,
  };
  const restored = render(Controls, { installation });
  expect(restored).toContain("开启企业插件");
  expect(restored).toContain("手动开启");
  expect(resultText({ ...installation, policy: "denied", observed: "restart-required", running: true })).toContain(
    "当前仍在运行，需要显式重启才能完成停用",
  );
  expect(render(Controls, { installation: { ...installation, policy: "denied" } })).not.toContain("开启企业插件");
  const recovery = render(Controls, { installation, recoveryOnly: true });
  expect(recovery).toContain("确认恢复使用");
  expect(recovery).not.toContain("开启企业插件");
  expect(render(Controls, { installation: { ...installation, manualEnableRequired: false }, recoveryOnly: true })).not.toContain("<button");
});
test("restored eligibility during a pending forced stop still explains the live process", () => {
  const { Controls } = component("../install-actions").createInstallActions({}, {});
  const html = render(Controls, {
    installation: {
      ...receipt,
      manualEnableRequired: true,
      policy: "allowed",
      running: true,
      observed: "restart-required",
    },
  });
  expect(html).toContain("仍在运行");
  expect(html).not.toContain("插件保持关闭");
});

test("member enable retries echo the observed epoch with the same ID, and a later grant needs a new click identity", async () => {
  const { createMemberToggle } = component("../install-actions");
  expect(typeof createMemberToggle).toBe("function");
  const requests = [];
  const toggle = createMemberToggle(async (method, input) => {
    requests.push({ method, ...input });
    if (requests.length !== 3) throw { error: "runtime-unavailable", status: 503 };
    return { ...receipt, observed: "running" };
  });
  const held = {
    ...receipt,
    workspaceId: "workspace",
    policy: "allowed",
    userEnabled: false,
    observed: "disabled",
    manualEnableRequired: true,
    enableEpoch: 3,
  };
  await expect(toggle(held)).rejects.toMatchObject({ status: 503 });
  await expect(toggle({ ...held, generation: 41 })).rejects.toMatchObject({ status: 503 });
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[1]).toMatchObject({ enabled: true, enableEpoch: 3, versionId: held.versionId });
  expect(await toggle({ ...held, enableEpoch: 4 })).toMatchObject({ observed: "running" });
  expect(requests[2].operationId).not.toBe(requests[0].operationId);
  expect(requests[2].enableEpoch).toBe(4);
});

test("a submission permission denial shows the actual reason without reconnecting a valid workspace", () => {
  const { Submissions } = component("submissions");
  snapshot = { denied: true, denial: { code: "submission-denied", wireCode: "SUBMISSION_DENIED" } };
  const html = render(Submissions, { api: {} });
  expect(html).toContain("当前账号无权投稿此插件");
  expect(html).not.toContain("工作台访问已失效");
  snapshot = { denied: true };
  expect(render(Submissions, { api: {} })).toContain("工作台访问已失效");
});

test("a disappeared submission closes the stale withdrawal and requests a fresh list", async () => {
  const { withdrawSubmission } = component("submissions");
  const state=createMarketState(), settled=[];
  await withdrawSubmission(state,{id:"old"},{withdraw:async()=>{throw {status:404};}},status=>settled.push(status));
  expect(settled).toEqual(["unavailable"]);
  await withdrawSubmission(state,{id:"old"},{withdraw:async()=>{throw {status:503};}},status=>settled.push(status));
  expect(settled).toEqual(["unavailable"]);
});
test("plugin publication and submission times use the same Shanghai calendar day", () => {
  const { pluginDate } = component("../view");
  expect(pluginDate("2026-12-04T16:01:00Z")).toBe("2026/12/5");
  expect(pluginDate("2026-12-04T16:01:00Z",true)).toContain("2026/12/5");
});

test("pending submissions freeze only the selected native name, including another workspace's records", () => {
  const { AuthorForm } = component("author");
  const chosen = { name: "B", packageName: "pkg-b", packageVersion: "1.0.0-9007199254740993", files: [] };
  const memory = { open: true, step: 3, target: { packageName: "pkg-b" }, chosen, name: "😀".repeat(100), notes: "更新" };
  const rows = [
    { ...chosen, packageName: "pkg-a", status: "pending", workspaceId: "other" },
    { ...chosen, packageVersion: "1.0.0-9007199254740992", status: "published" },
  ];
  const view = (records) => render(AuthorForm, { records, memory });
  const html = view(rows);
  expect(html).toContain("检查并提交");
  expect(html).not.toMatch(/disabled=""[^>]*>提交审核/);
  expect(html).not.toContain("包版本必须高于");
  expect(html).not.toMatch(/maxLength=/i);
  expect(view([...rows, { ...chosen, status: "pending", workspaceId: "other" }])).toContain("此插件已有待审投稿");
  expect(view(rows).includes("插件名称最多")).toBe(false);
  memory.name = "😀".repeat(121);
  expect(view(rows)).toContain("插件名称最多");
});

test.each([["install", "继续安装"], ["update", "继续更新"]])("a pending %s has one recovery button on its own card", (resumeAction, label) => {
  const pending = { source: "host", resourceId, operationId: "saved", phase: "checking", observed: "missing", resumable: true, resumeAction };
  const listing = { rows: [row], receipts: [pending] };
  snapshot = { list: { status: "ready", data: listing }, inventory: { status: "ready", data: { listing, items: [] } } };
  const { createInstallActions } = component("../install-actions");
  const renderCard = () => render(Catalog, { api: {}, connection: {}, actions: createInstallActions({}, {}) });
  const html = renderCard();
  expect(html.split("</article>")[0]).toContain(">" + label + "</button>");
  expect(html.split(label)).toHaveLength(2);
  expect(html).not.toContain(">安装</button>");
  pending.observed = "restart-required";
  expect(renderCard()).toContain("核对重启结果");
  expect(renderCard()).not.toContain(label);
});

test("the enterprise tab exposes a missing installation's original operation even with an empty directory", () => {
  const waiting = {
    resourceId,
    operationId: "old-operation",
    phase: "uncertain",
    observed: "missing",
    resumable: true,
    source: "host",
  };
  snapshot = { list: { status: "ready", data: { rows: [], receipts: [waiting] } } };
  const html = render(Catalog, {
    api: {},
    connection: {},
    actions: { Continue: ({ installation }) => installation.operationId },
  });
  expect(html).toContain("old-operation");
});

test("failed managed toggles expose their own operation ID", async () => {
  const { createMemberToggle } = component("../install-actions");
  let expected;
  const toggle = createMemberToggle(async (_, input) => {
    expected = input.operationId;
    throw { error: "receipt-pending" };
  });
  const error = await toggle({ resourceId, versionId, userEnabled: true }).catch((error) => error);
  expect(error.operationId).toBe(expected);
});

test("a historical or unknown version never describes the currently installed bundle", () => {
  for (const installation of [
    { ...receipt, source: "workspace-report", fresh: false, observed: "unknown" },
    { ...receipt, source: "workspace-report", fresh: true },
    { ...receipt, source: "host", observed: "unknown" },
  ]) {
    const html = render(InstallFacts, { row, installed: installation, versions: history });
    expect(html).toContain("安装版本");
    expect(html).not.toContain("版本变更");
    expect(html).not.toContain("v1.0.7");
  }
});

test("an uncertain hidden author write always exposes its original recovery action after remount", () => {
  const { AuthorForm } = component("author");
  const memory = { chosen: { packageName: "pkg", packageVersion: "1.0.0", files: [] }, name: "原投稿", notes: "说明", attempt: { operationId: "original-operation", stage: "核对上传回执" } };
  const html = render(AuthorForm, { records: [], memory });
  expect(html).toContain("原投稿结果待确认");
  expect(html).toContain("original-operation");
  expect(html).toContain("核对原投稿");
});

test("aggregate recheck discards the React event and classified fallback guidance retains a safe file location", () => {
  const { AuthorIssues, authorIssueDescription } = component("author-issues");
  const calls=[];
  const tree=AuthorIssues({issues:[{scope:"source",projectId:"workspace/a",code:"missing-entry"},{scope:"source",projectId:"workspace/b",code:"missing-entry"}],recheck:(...args)=>calls.push(args)});
  tree.props.children[0].props.recheck({type:"click"});
  expect(calls).toEqual([[]]);
  const info=authorIssueDescription({scope:"source",projectId:"workspace/a",code:"missing-entry",location:"dist/host.mjs"});
  expect(info.location).toBe("dist/host.mjs");
  expect(info.copyText).toContain("dist/host.mjs");
});

test("a relinked enterprise archive needs confirmation tied to the current native link", async () => {
  const local = { packageName: row.packageName, packageVersion: "1.0.7", nativeIdentity: "new-link", enabled: true, running: true, observed: "running" };
  const installed = { ...receipt, ...local, observed: "unknown", ownership: "reconfirm", policy: "allowed" };
  const html = catalogInventory([local], [installed]);
  expect(html).toContain("升级到 v1.2.0");
  expect(html).toContain("企业安装记录已变化");
  expect(html).not.toContain("中管理此插件");
  const confirm = render(InstallConfirm, { row, snapshot: {}, installed, versions: history });
  for (const text of ["v1.0.7 → v1.2.0", "核验旧版归档", "确认更新"]) expect(confirm).toContain(text);
  let request;
  await installVersion({ row, installed, state: createMarketState(), signal: new AbortController().signal,
    api: { version: async () => ({ ...row, current: true }) }, actions: { install: input => { request = input; } }, operationId: "op" });
  expect(request).toEqual({ resourceId, versionId, sha256: row.definition.sha256, operationId: "op", reconfirmIdentity: local.nativeIdentity });
  for (const patch of [{ ownership: "unmatched" }, { nativeIdentity: "stale" }, { resumable: true }])
    expect(catalogInventory([local], [{ ...installed, ...patch }])).not.toContain("升级到");
});

test("managed upgrades require a newer version and no pending restart", () => {
  const local = { packageName: row.packageName, packageVersion: "1.2.0-rc.3", nativeIdentity: "instance", observed: "running" };
  const managed = { ...receipt, ...local, policy: "allowed" };
  expect(catalogInventory([local], [managed])).toContain("升级到 v1.2.0");
  expect(catalogInventory([local], [{ ...managed, observed: "restart-required" }])).not.toContain("升级到");
  for (const observed of ["failed", "unknown"])
    expect(catalogInventory([local], [{ ...managed, ownership: "managed", observed }])).toContain("升级到");
  for (const packageVersion of ["1.2.0", "1.10.0", "1.2.0+local", "invalid", null])
    expect(catalogInventory([{ ...local, packageVersion }], [{ ...managed, packageVersion }])).not.toContain("升级到");
});


test("transient Host observation failures never direct a local enterprise user to personal management", () => {
  const local = { packageName: row.packageName, packageVersion: "1.0.0", observed: "running", running: true, enabled: true };
  for (const status of ["loading", "error", "unavailable"]) {
    const html = catalogInventory([local], [], "ready", status);
    expect(html).toContain("核对企业安装记录");
    expect(html).not.toContain("中管理此插件");
    expect(html).not.toContain("升级到");
  }
});

for (const control of ["Continue", "Controls"]) {
  test.each([401, 403])(control + " clears the current view on %d but ignores a previous connection's denial", async status => {
    const { createInstallActions } = component("../install-actions", {
      ...serverReact,
      useState: initial => [typeof initial === "function" ? initial() : initial, () => {}],
      useEffect() {},
    });
    const state = createMarketState();
    const requests = [];
    const actions = createInstallActions({
      rpc: { async call(_path, _method, { args }) {
        requests.push(args.input);
        throw Error("opaque native failure");
      } },
    }, { currentBinding: () => "binding", installed: async () => { throw { status }; } });
    const click = () => {
      const node = actions[control]({
        installation: { ...receipt, operationId: "original", policy: "allowed", resumable: true },
        refresh: () => { throw Error("must not reload on denial"); },
        onDenied: state.denialHandler(),
      });
      return node.props.children.at(-1).props.onClick();
    };
    await state.read("list", async () => [row]);
    const old = click();
    state.reset();
    await state.read("list", async () => [other]);
    await old;
    expect(state.getSnapshot().list.data).toEqual([other]);
    await state.read("detail", async () => other);
    const current = click();
    await state.read("inventory", async () => [other], true);
    await current;
    expect(state.getSnapshot()).toEqual({ denied: true });
    expect(requests.map(input => input.method)).toEqual(Array(2).fill(control === "Continue" ? "resume" : "toggle"));
    if (control === "Continue") expect(requests.map(input => input.operationId)).toEqual(["original", "original"]);
  });
}

test("a hidden denial is delivered on remount only to the same native generation", async () => {
  const { registerMarket } = component("../client");
  const { settleHiddenAuthorAttempt } = component("../author-attempt");
  const { AuthorForm } = component("author", {
    ...serverReact,
    useState: initial => [initial(), () => {}],
    useLayoutEffect: effect => effect(),
  });
  let id = 1, submissions;
  registerMarket({
    connection: { generation: { getSnapshot: () => ({ id }) } },
    effect() {},
    slots: {
      inject: (_, register) => register(),
      register({ id }, render) { if (id.endsWith("/submissions")) submissions = render; },
    },
  }, { AuthorForm, api: { currentBinding: () => "same-binding" } });
  const { authorDraft } = submissions().props;
  const state = createMarketState();
  const check = Promise.withResolvers();
  const old = authorDraft.get();
  old.attempt = { cancel: () => check.promise };
  const pending = settleHiddenAuthorAttempt(old, old.attempt);
  id++;
  const current = authorDraft.get();
  current.notes = "new draft";
  check.reject({ status: 401 });
  await pending;
  expect(authorDraft.get()).toEqual({ notes: "new draft" });
  current.attempt = { cancel: async () => { throw { status: 403, code: "maintainer-required" }; } };
  await settleHiddenAuthorAttempt(current, current.attempt);
  expect(AuthorForm({ memory: authorDraft.get(), onDenied: state.denialHandler() })).toBeNull();
  await Promise.resolve();
  expect(state.getSnapshot().denial.code).toBe("maintainer-required");
});
