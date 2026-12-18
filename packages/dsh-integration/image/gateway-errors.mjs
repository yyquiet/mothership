export const gatewayDenials = {
  mothership_account_paused: "企业模型访问已暂停，请联系系统管理员。",
  mothership_owner_inactive: "当前工作台或成员已停用。",
  mothership_model_unavailable: "此模型不可用或未向当前组织授权。",
  mothership_authorization_pending: "模型授权配置尚未同步完成，请稍后重试。",
};

/** Only managed routes translate platform-owned permission codes; provider auth/quota handling stays native. */
function translate(event) {
  if (event.type !== "finish" || event.reason?.kind !== "error" || typeof event.reason.failure?.message !== "string") return event;
  const failure = event.reason.failure;
  const match = /^403:\s*(\{.*\})$/s.exec(failure.message);
  if (!match) return event;
  try {
    const data = JSON.parse(match[1]);
    const message = typeof data.code === "string" && Object.hasOwn(gatewayDenials, data.code) ? gatewayDenials[data.code] : undefined;
    return message ? { ...event, reason: { ...event.reason, failure: { ...failure, code: "HTTP_403", message } } } : event;
  } catch { return event; }
}

/** Wraps both native call paths without changing prepared-call cleanup or personal adapters. */
export function wrapGatewayAdapter(adapter) {
  const wrap = stream => (async function* () { for await (const event of stream) yield translate(event); })();
  return new Proxy(adapter, { get(target, key) {
    if (key === "stream") return (...args) => wrap(target.stream(...args));
    if (key === "prepareCall" && typeof target.prepareCall === "function") return async (...args) => {
      const prepared = await target.prepareCall(...args);
      return new Proxy(prepared, { get(call, field) {
        if (field === "stream") return (...streamArgs) => wrap(call.stream(...streamArgs));
        const value = Reflect.get(call, field, call);
        return typeof value === "function" ? value.bind(call) : value;
      } });
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
