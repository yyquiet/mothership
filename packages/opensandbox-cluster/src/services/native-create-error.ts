import { nativeCreateReason } from "../../error-contract";

/** Native messages can contain command lines or credentials. Only documented codes are public. */
export async function nativeCreateError(response: Pick<Response, "status" | "json">) {
  let code: unknown;
  try {
    const value = (await response.json()) as {
      detail?: { code?: unknown };
      error?: { code?: unknown };
      code?: unknown;
    } | null;
    code = (value?.detail ?? value?.error ?? value)?.code;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const reason = nativeCreateReason(code);
  const definitive =
    (response.status >= 400 && response.status < 500 && ![408, 499].includes(response.status)) ||
    (response.status === 500 && reason !== undefined);
  return {
    message:
      reason === "IMAGE_PULL"
        ? "image pull failed"
        : reason === "START_FAILED"
          ? "sandbox start failed"
          : `native create HTTP ${response.status}`,
    definitive,
    reason,
  };
}
