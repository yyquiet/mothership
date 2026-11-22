const namespace = "agent-default-model";
const stock = { provider: "deepseek-official", model: "deepseek-flash" };

function same(left, right) {
  return left?.provider === right.provider && left.model === right.model;
}

/** Sets the native default only for a profile still using the unavailable stock route. */
export async function initializeGatewayDefault(rpc, candidate) {
  if (!candidate) return;
  const catalog = await rpc("session/modelCatalog");
  const available = ({ provider, model }) => catalog.groups.some(
    (group) => group.id === provider && group.models.some(({ id }) => id === model),
  );
  if (!same(catalog.default, stock) || available(stock)) return;
  if (!available(candidate)) throw new Error("The gateway model is not in the DSH catalog");

  const { writable, namespaces } = await rpc("settings/describe");
  const setting = namespaces.find(({ ns }) => ns === namespace);
  if (!writable || !setting?.user) throw new Error("The native model default is not editable");
  if (Object.keys(setting.user).length || (setting.value && !same(setting.value, stock))) return;
  const result = await rpc("settings/replace", { ns: namespace, section: candidate, expectedRevision: setting.revision });
  if (!same(result.value, candidate)) throw new Error("DSH did not save the gateway default");
}

/** Exchanges the launch token on the local DSH listener without exposing it to the browser. */
export async function exchangeDshSession(upstream, token, signal) {
  const root = new URL("/", upstream);
  root.searchParams.set("token", token);
  const response = await fetch(root, { redirect: "manual", signal });
  const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  await response.body?.cancel();
  if (response.status !== 303 || !cookie.startsWith("dsh-auth-")) throw new Error("DSH refused the launch token");
  return cookie;
}

/** Uses the pinned DSH Web RPC to initialize the editable native model default. */
export async function seedGatewayDefault(upstream, token, candidate) {
  if (!candidate) return;
  const signal = AbortSignal.timeout(8000);
  const cookie = await exchangeDshSession(upstream, token, signal);
  await initializeGatewayDefault(async (method, args = {}) => {
    const response = await fetch(new URL("/api/" + method, upstream), {
      method: "POST", redirect: "error", signal,
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args } }),
    });
    if (!response.ok) throw new Error("Native settings are unavailable");
    const { result } = await response.json();
    if (!result?.ok) throw new Error("Native settings rejected the request");
    return result.value;
  }, candidate);
}
