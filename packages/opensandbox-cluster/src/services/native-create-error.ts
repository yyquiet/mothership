/** Extract a safe diagnostic message without classifying native failures by their wording. */
export async function nativeCreateError(response: Pick<Response, "status" | "json">, secrets: string[] = []) {
  let message = `native create HTTP ${response.status}`;
  let code: string | undefined;
  try {
    const value = (await response.json()) as {
      detail?: { code?: unknown; message?: unknown };
      error?: { code?: unknown; message?: unknown };
      code?: unknown;
      message?: unknown;
    } | null;
    const detail = value?.detail ?? value?.error ?? value;
    if (typeof detail?.code === "string") code = detail.code;
    if (typeof detail?.message === "string") message = detail.message;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  for (const secret of secrets) if (secret) message = message.replaceAll(secret, "[redacted]");
  // Node errors can include authenticated registry URLs or credential-bearing command arguments.
  message = Array.from(message.replace(/https?:\/\/\S+/g, "[node URL]"), (character) =>
    character.charCodeAt(0) < 32 ? " " : character,
  )
    .join("")
    .slice(0, 500);
  const definitive =
    (response.status >= 400 && response.status < 500 && ![408, 499].includes(response.status)) ||
    (response.status === 500 &&
      ["DOCKER::SANDBOX_START_FAILED", "DOCKER::SANDBOX_IMAGE_PULL_FAILED"].includes(code ?? ""));
  return { message, definitive };
}
