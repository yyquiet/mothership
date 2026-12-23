/**
 * DSH 0.2.2 rejects failed HTTP calls with an opaque Error. Only trust a structured
 * denial or recheck the pinned browser binding on a failed transport. Never replay the RPC.
 */
export async function callPluginHost(connection, api, endpoint, input, signal) {
  let reply;
  try {
    reply = await connection.rpc.call("/api", endpoint, { args: { input } }, signal);
  } catch (cause) {
    signal?.throwIfAborted();
    if ([401, 403].includes(cause?.status)) throw { status: cause.status };
    if (input.method === "cancel") throw { transport: true };
    const timeout = AbortSignal.timeout(5000);
    try {
      const verify = input.method === "draft" ? api.authorTargets : api.installed;
      await verify(signal ? AbortSignal.any([timeout, signal]) : timeout);
    } catch (check) {
      if ([401, 403].includes(check?.status)) throw { status: check.status };
    }
    throw { transport: true };
  }
  signal?.throwIfAborted();
  const value = reply?.value;
  if (reply?.ok !== true || !value || typeof value !== "object" || Array.isArray(value)) throw { invalid: true };
  const failed = Object.hasOwn(value, "error");
  if (Object.hasOwn(value, "ok") === failed || (failed && (typeof value.error !== "string" || !value.error)))
    throw { invalid: true };
  return value;
}
