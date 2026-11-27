import { expect, test } from "bun:test";
import { wrapGatewayAdapter } from "../../../packages/dsh-integration/image/gateway-errors.mjs";

const quota = '429: {"message":"本周期额度已用完","type":"insufficient_quota","code":"insufficient_quota"}';
const pause = '403: {"message":"企业模型访问已暂停，请联系系统管理员。","type":"access_denied","code":"mothership_account_paused"}';
const event = message => ({ type: "finish", reason: { kind: "error", failure: { code: "AUTH", message } } });

test("managed adapters preserve quota and auth errors, and present trusted business denials in direct and prepared streams", async () => {
  let disposed = false;
  const events = [event(quota), event(pause), event('401: Invalid API key'), { type: "text", text: "OK" }];
  const native = { async *stream() { yield* events; }, async prepareCall() { return { stream: () => native.stream(), dispose: () => { disposed = true; } }; } };
  const wrapped = wrapGatewayAdapter(native);
  for (const output of [await Array.fromAsync(wrapped.stream({})), await Array.fromAsync((await wrapped.prepareCall({})).stream())]) {
    expect(output[0]).toEqual(events[0]);
    expect(output[1]).toMatchObject({ type: "finish", reason: { kind: "error", failure: { code: "HTTP_403", message: "企业模型访问已暂停，请联系系统管理员。" } } });
    expect(output[2]).toEqual(events[2]);
    expect(output[3]).toEqual(events[3]);
  }
  const prepared = await wrapped.prepareCall({}); prepared.dispose(); expect(disposed).toBe(true);
});

test("malformed or unrecognized upstream errors never become a platform business denial", async () => {
  for (const message of ['403: {bad', '403: {"code":"other","message":"unsafe"}', '403: {"code":"mothership_account_paused","message":"unsafe provider text"}']) {
    const original = event(message);
    const adapter = wrapGatewayAdapter({ async *stream() { yield original; } });
    const output = await Array.fromAsync(adapter.stream({}));
    if (message.includes('mothership_account_paused')) expect(output[0].reason.failure.message).toBe("企业模型访问已暂停，请联系系统管理员。");
    else expect(output[0]).toEqual(original);
  }
});
