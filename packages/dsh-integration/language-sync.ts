/** The tab link carries presentation state only. Never send the handoff ticket or account data. */
export const languageChannel = "mothership:workbench-language";
export type SharedLanguage = "zh-CN" | "en-US";
export type LanguageMessage = {
  channel: typeof languageChannel;
  link: string;
  type: "hello" | "ready" | "refresh" | "change" | "leaving";
  language?: SharedLanguage;
  /** On first ready, a native click takes precedence without disclosing a DSH-only locale. */
  localChoice?: true;
};

/** Validate structured-clone input independently of the caller's origin and source checks. */
export function isLanguageMessage(value: unknown): value is LanguageMessage {
  if (!value || typeof value !== "object") return false;
  const { channel, link, type, language, localChoice } = value as LanguageMessage;
  if (channel !== languageChannel || typeof link !== "string" || !/^[a-f0-9]{32}$/.test(link)) return false;
  if (localChoice !== undefined && (type !== "ready" || localChoice !== true)) return false;
  if (type === "hello" || type === "change") return language === "zh-CN" || language === "en-US";
  return (type === "ready" || type === "refresh" || type === "leaving") && language === undefined;
}

/** Retry only the browser handshake during navigation. Stop on acknowledgment, close or timeout. */
export function languageHandshake(send: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  const start = (attempt = 0) => {
    stop();
    timer = setTimeout(() => {
      if (send() && attempt < 7) start(attempt + 1);
    }, Math.min(250 * 2 ** attempt, 4000));
  };
  return { start, stop };
}
