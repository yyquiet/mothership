import { MessageError } from "@mothership/ui/i18n";
import { ApiError, type RequestApi } from "./api";

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
export const unconfirmed = "console.localConnectionUnconfirmed";

/** A stale console or platform must never turn a direct launch into a relay navigation. */
export function localOperation(result: { url: string; operationId?: string }, expectedOriginId?: string): string {
  const url = new URL(result.url);
  const originId = /^l-([\da-f-]+)\.[\da-f]{32}\.localhost$/.exec(url.hostname)?.[1];
  if (url.protocol !== "http:" || url.username || url.password || !url.port ||
      !originId || !uuid.test(originId) ||
      (expectedOriginId && expectedOriginId !== originId) || url.pathname !== "/_handoff" || !url.hash ||
      [...url.searchParams.keys()].some(key => key !== "returnTo") || url.searchParams.getAll("returnTo").length > 1 ||
      !result.operationId || !uuid.test(result.operationId)) {
    throw new MessageError("console.invalidLocalAddress");
  }
  return result.operationId;
}

/** A stalled catalog refresh must not keep both open buttons locked after cancellation. */
export async function refreshForLocalRetry(refresh: () => Promise<unknown>) {
  const deadline = AbortSignal.timeout(1000);
  return Promise.race([
    refresh().then(() => true, () => false),
    new Promise<boolean>(resolve => deadline.addEventListener("abort", () => resolve(false), { once: true })),
  ]);
}

type Receipt = { status: "pending" | "confirmed" | "cancelled" };

/** The platform settles confirmation versus cancellation, including when a poll stalls at the deadline. */
export async function waitForLocalHandoff(api: RequestApi, path: string, operationId: string, signal: AbortSignal) {
  const url = path + "/local-handoffs/" + operationId;
  const deadline = AbortSignal.timeout(5000);
  const polling = AbortSignal.any([signal, deadline]);
  while (!polling.aborted) {
    try {
      const { status } = await api<Receipt>(url, "GET", undefined, polling);
      if (status === "confirmed" || status === "cancelled") return status;
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) throw error;
    }
    if (!polling.aborted) await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        polling.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, 500);
      polling.addEventListener("abort", done, { once: true });
    });
  }
  signal.throwIfAborted();
  try {
    const { status } = await api<Receipt>(url, "DELETE", undefined, AbortSignal.any([signal, AbortSignal.timeout(3000)]));
    if (status === "confirmed" || status === "cancelled") return status;
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
  }
  throw new MessageError(unconfirmed);
}
