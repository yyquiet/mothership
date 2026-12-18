import { expect, test } from "bun:test";
import { gatewayFailure } from "../image/api.mjs";
import { relaySync } from "../image/bootstrap.mjs";
import { installerFailure } from "../image/cloud-release-ipc.mjs";
import { ReleaseError } from "../image/cloud-release-install.mjs";
import { updateFailureKey, updateOutcome, restartReasons, updateReasons } from "../image/appearance/failures.mjs";
import { createWorkbenchAccount } from "../image/appearance/account.mjs";
import { gatewayDenials, wrapGatewayAdapter } from "../image/gateway-errors.mjs";
import { installModelFeedback, localizedModelNode } from "../image/resources/model-failure.mjs";
import { createMarketApi } from "../image/plugins/api.mjs";
import { createMarketState } from "../image/plugins/state.mjs";
import { callPluginHost } from "../image/plugins/rpc.mjs";
import { inspectionReasons, installReasons, submissionReasons, pluginReason, reasonKey } from "../image/plugins/failures.mjs";
import { installLocale } from "../image/locale.mjs";
import zh from "../image/locales/zh.json" with { type: "json" };
import en from "../image/locales/en.json" with { type: "json" };

const requestId = crypto.randomUUID();
const marker = "DO_NOT_ECHO";
const response = (code, status = 409, trace = requestId) => Response.json({
  requestId, error: { code, message: marker, details: { params: { lng: "fr", defaultValue: marker }, diagnostic: marker } },
}, { status, headers: { "X-Request-Id": trace } });

test("Host classifications and gateway reasons require both native dictionaries, including zero-parameter templates", () => {
  for (const table of [restartReasons, updateReasons, inspectionReasons, installReasons, submissionReasons]) {
    for (const [code, key] of Object.entries(table)) {
      for (const pack of [zh, en]) {
        expect(pack[key]?.trim(), code).toBeTruthy();
        expect(pack[key], code).not.toMatch(/\{\w+\}/);
      }
    }
  }
  expect(reasonKey(installReasons, "__proto__")).toBeUndefined();
  expect(pluginReason("CONSTRUCTOR")).toBeUndefined();
  expect(pluginReason("WORKSPACE_UNAVAILABLE")).toBeUndefined();
  expect(pluginReason("VERSION_NOT_NEW")).toBe("version-not-new");
});

test("mismatched traces, malformed bodies and internal failures never authorize specific recovery", async () => {
  expect(await gatewayFailure(response("BUSY", 409, "different"))).toEqual({ status: 409 });
  expect(await gatewayFailure(response("INVALID__REASON"))).toEqual({ status: 409 });
  expect(await gatewayFailure(response("BUSY", 500))).toEqual({ status: 500, requestId });
  expect(await gatewayFailure(new Response(marker, { status: 401 }))).toEqual({ status: 401 });
  expect(await gatewayFailure(Response.json({ requestId: marker, error: { code: "BUSY", message: marker } },
    { status: 409 }))).toEqual({ status: 409, code: "BUSY" });
  expect(updateFailureKey({ status: 403, code: "BUSY" }, "restart")).toBe("workspaceAccessExpiredOpenTheWorkspaceAgain");
  expect(updateFailureKey({ status: 504, code: "RELAY_UNREACHABLE" }, "restart")).toBe("restartRequested");
  expect(updateFailureKey({ status: 503, code: "RELAY_UNREACHABLE" }, "check")).toBe("runtimeRelayUnavailable");
  expect(updateFailureKey({ status: 503, code: "FUTURE" }, "check")).toBe("couldNotCheckForDSHUpdatesReopen");
});

test("an unconfirmed restart keeps its trace and cannot change access or update guidance", async () => {
  const failure = await gatewayFailure(response("RESULT_UNKNOWN", 503));
  expect(failure).toEqual({ status: 503, code: "RESULT_UNKNOWN", requestId });
  expect(updateFailureKey(failure, "restart")).toBe("restartCouldNotBeConfirmedReconnectTo");
  expect(updateFailureKey(failure, "check")).toBe("couldNotCheckForDSHUpdatesReopen");
  expect(updateFailureKey({ ...failure, status: 401 }, "restart")).toBe("workspaceAccessExpiredOpenTheWorkspaceAgain");
  expect(updateFailureKey({ status: 503, code: "WORKBENCH_RESTART_REJECTED" }, "restart")).toBe("restartFailed");
  expect(updateFailureKey({ status: 503, code: "START_FAILED" }, "restart")).toBe("runtimeStartFailed");
});

test("a market write keeps only the classified reason and the transport ID, then drops them on success", async () => {
  let count = 0;
  const api = createMarketApi(async () => {
    count++;
    if (count === 1) return Response.json({ requestId, data: [] }, { headers: { "x-mothership-plugin-binding": "scope" } });
    return response("SUBMISSION_CHANGED");
  });
  await api.submissions();
  const market = createMarketState();
  await market.read("withdraw", signal => api.withdraw({ id: crypto.randomUUID(), revision: 1 }, signal));
  expect(market.getSnapshot().withdraw).toEqual({ status: "error", failure: {
    status: 409, requestId, code: "submission-changed", wireCode: "SUBMISSION_CHANGED",
  } });
  expect(count).toBe(2);
  await market.read("withdraw", async () => "done");
  expect(market.getSnapshot().withdraw).toEqual({ status: "ready", data: "done" });
});

test("opaque native exceptions only trigger a read of the original binding, never permission decisions or write replay", async () => {
  let writes = 0, reads = 0, denied = false;
  const rpc = { async call() { writes++; throw Error("anything: HTTP 403"); } };
  const api = { async installed() { reads++; if (denied) throw { status: 401 }; } };
  const call = signal => callPluginHost({ rpc }, api, "mothershipPluginInstall/invoke", { method: "install" }, signal);
  await expect(call()).rejects.toEqual({ transport: true });
  denied = true;
  await expect(call()).rejects.toEqual({ status: 401 });
  expect([writes, reads]).toEqual([2, 2]);
  rpc.call = async () => { throw { status: 403, message: marker }; };
  await expect(call()).rejects.toEqual({ status: 403 });
  rpc.call = async () => ({ ok: false, error: { code: "ACCOUNT_CHANGED", message: marker } });
  await expect(call()).rejects.toEqual({ invalid: true });
  expect(reads).toBe(2);
});

test("account hints are cleared on recovery without retaining the expired account", async () => {
  let status = 401;
  const account = createWorkbenchAccount(async () => status ? response("BUSY", status) :
    Response.json({ requestId, data: { name: "Fixture", email: "fixture@example.test", organizationName: "Test" } }));
  await account.refresh();
  expect(account.getFailure()).toBe("workspaceAccessExpiredOpenTheWorkspaceAgain");
  status = 503;
  await account.refresh();
  expect(account.getSnapshot()).toBeNull();
  expect(account.getFailure()).toBe("workspaceAccountUnavailable");
  status = 0;
  await account.refresh();
  expect(account.getFailure()).toBeUndefined();
  account.dispose();
});

test("Bootstrap and installer expose finite diagnostics while keeping download and compatibility signals", () => {
  for (const state of ["disabled", "current", "pending", "unknown"]) expect(relaySync(state)).toBe(state);
  for (const value of [null, marker, { message: marker }]) expect(relaySync(value)).toBe("unknown");
  for (const code of ["RELEASE_CHANGED", "DOWNLOAD_FAILED", "INCOMPATIBLE_BASE", "INTEGRITY_FAILED"])
    expect(installerFailure(new ReleaseError(code))).toBe(code);
  expect(installerFailure(Object.assign(Error(marker), { code: "EACCES" }))).toBe("INTEGRITY_FAILED");
  expect(installerFailure(new ReleaseError(marker))).toBe("INTEGRITY_FAILED");
});

test("current locale formats saved rollback reasons and native retry/turn props without changing the stream", async () => {
  let language = "en", dispose;
  installLocale({ effect: fn => { dispose = fn(); }, locale: {
    register: () => () => {}, getSnapshot: () => ({ active: language }),
    bind: () => (key, params) => ({ zh, en })[language][key].replace(/\{(\w+)\}/g, (_, name) => params[name]),
  } }, "test");
  try {
    const state = { dsh: "ready", compatible: true, operation: { phase: "rolledBack", errorCode: "INTEGRITY_FAILED" } };
    const stream = async function* (event) { yield event; };
    const adapter = wrapGatewayAdapter({ stream, prepareCall: async () => ({ stream }) });
    for (const [code, description] of Object.entries(gatewayDenials)) {
      expect(zh[code]).toBe(description);
      const event = { type: "finish", reason: { kind: "error", failure: {
        code: "AUTH", message: '403: ' + JSON.stringify({ code, message: marker }),
      } } };
      for (const call of [adapter, await adapter.prepareCall()]) {
        const [out] = await Array.fromAsync(call.stream(event));
        const failure = out.reason.failure;
        expect(failure).toEqual({ code: "HTTP_403", message: description });
        const terminal = { data: { kind: "turn-error", ...failure } };
        const retry = { data: { current: { kind: "model-retry", failure }, attempts: [] } };
        for (language of ["zh", "en", "zh"]) {
          const pack = { zh, en }[language];
          expect(localizedModelNode(terminal).data.message).toBe(pack[code]);
          expect(localizedModelNode(retry).data.current.failure.message).toBe(pack[code]);
          expect(updateOutcome(state, "local")).toContain(pack.runtimeIntegrityFailed);
          expect(updateOutcome(state, "cloud")).toContain(pack.runtimeRolledBack);
        }
        expect(failure.message).toBe(description);
      }
    }
    for (const code of ["AUTH", "QUOTA", "RATE_LIMIT", "OTHER"]) {
      const node = { data: { code, message: zh.mothership_account_paused } };
      expect(localizedModelNode(node)).toBe(node);
    }
    const legacy = { data: { code: "HTTP_403", message: "Third-party text" } };
    expect(localizedModelNode(legacy)).toBe(legacy);
    expect(updateOutcome({ ...state, compatible: false, lastError: "RELEASE_CHANGED" }, "local")).toBe(zh.runtimeReleaseTooOld);
    expect(updateOutcome({ ...state, operation: { phase: "failed", errorCode: marker } })).toBe(zh.runtimeFailedReady);
  } finally { dispose(); }
});

test("a late native Chat registration is decorated once and unload releases both the renderer and subscription", () => {
  const rows = [];
  let update, stop;
  const slots = {
    inject(name, start) { expect(name).toBe("conversation.chat.node"); stop = start(); },
    subscribe(_, fn) { update = fn; return () => { update = undefined; }; },
    entries() { return [...rows]; },
    register(options, component) {
      const row = { options, locale: options.locale, component };
      rows.unshift(row);
      return () => { rows.splice(rows.indexOf(row), 1); };
    },
  };
  installModelFeedback(slots, (component, props) => component(props));
  expect(rows).toHaveLength(0);
  const original = slots.register({ key: "turn-error", locale: "chat" }, props => props);
  update();
  update();
  expect(rows).toHaveLength(2);
  const props = { node: { data: {} } };
  expect(rows[0].component(props)).toBe(props);
  original();
  update();
  expect(rows).toHaveLength(0);
  slots.register({ key: "turn-error", locale: "custom" }, () => {});
  slots.register({ key: "model-retry", locale: "chat" }, () => {});
  update();
  expect(rows).toHaveLength(3);
  expect(rows[0].options.key).toBe("model-retry");
  stop();
  expect(update).toBeUndefined();
  expect(rows).toHaveLength(2);
});
