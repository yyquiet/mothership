import { gatewayDenials } from "../gateway-errors.mjs";
import { msg } from "../locale.mjs";

// The pinned Chat projection retains only HTTP_403 and the approved public description.
// This lookup changes display text only. It must never influence auth, retry, history or the model's input.
const translations = new Map(Object.entries(gatewayDenials).map(([key, text]) => [text, key]));

export function localizedModelNode(node) {
  const data = node?.data;
  const retry = data?.current?.kind === "model-retry";
  const failure = retry ? data.current?.failure : data;
  const key = failure?.code === "HTTP_403" && translations.get(failure.message);
  if (!key) return node;
  const translated = { ...failure, message: msg(key) };
  return { ...node, data: retry ? { ...data, current: { ...data.current, failure: translated } } : translated };
}

/** The native slot declaration can precede the Chat contributions, including after a plugin reload. */
export function installModelFeedback(slots, render) {
  const slot = "conversation.chat.node";
  if (!slots.entries || !slots.subscribe) return;
  slots.inject(slot, () => {
    const active = new Map();
    let closed = false;
    function sync() {
      if (closed) return;
      const entries = slots.entries(slot);
      for (const key of ["turn-error", "model-retry"]) {
        const previous = active.get(key);
        const entry = entries.find(row => row.options.key === key && row.component !== previous?.component);
        if (previous && previous.entry === entry) continue;
        previous?.dispose();
        active.delete(key);
        // Never claim an empty cell or displace a custom renderer.
        if (entry?.locale !== "chat" || !entry.component) continue;
        const component = props => render(entry.component, props);
        const dispose = slots.register({ name: slot, key, priority: -100, locale: entry.locale }, component);
        active.set(key, { entry, component, dispose });
      }
    }
    sync();
    const unsubscribe = slots.subscribe(slot, sync);
    return () => {
      closed = true;
      unsubscribe();
      for (const { dispose } of active.values()) dispose();
      active.clear();
    };
  });
}
