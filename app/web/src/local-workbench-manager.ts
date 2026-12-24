import { currentLanguage } from "@mothership/ui/i18n";
import type { LocalWorkbench, PairingIssuance, TargetOS } from "@mothership/workbenches/contracts";
import type { RequestApi } from "./api";

const extensions = { windows: ".cmd", macos: ".command", linux: ".sh" };
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;
const placeholder = "@WORKBENCH_PAYLOAD@";

/** Use the name for a readable download only. The launcher identifies the workspace from the payload. */
export function managerFilename(item: LocalWorkbench, os: TargetOS) {
  const name = item.name.replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/gu, "").replace(/^[.\s]+|[.\s]+$/g, "");
  return (name && !reserved.test(name) ? name : "workbench-" + item.id.slice(0, 8)) + extensions[os];
}

/** Only an explicit issuance can add credentials. Catalog pairings are never copied to the file. */
export async function managerFile(raw: RequestApi["raw"], signal: AbortSignal, platform: string, item: LocalWorkbench, issuance?: PairingIssuance) {
  if (!(issuance?.workbench ?? item).canDownloadManager || (!issuance && !item.bindingGeneration))
    throw new Error("Manager unavailable");
  // Capture the click, even if the tab changes languages while the template is in flight.
  // Only fixed literals may be inserted into the executable part of the entry.
  const language = currentLanguage() === "en-US" ? "en-US" : "zh-CN";
  const pairing = issuance?.pairing;
  const os = pairing?.targetOS ?? item.targetOS;
  const path = "/downloads/local-workbench/v1/manage." + (os === "windows" ? "cmd" : "sh");
  const response = await raw(path, { mode: "same-origin", redirect: "error", cache: "no-store", signal });
  if (response.status !== 200 || response.redirected || response.url && response.url !== platform + path)
    throw new Error("Unexpected manager response");
  const template = new TextDecoder("utf-8", { fatal: true }).decode(await response.arrayBuffer());
  if (!template.includes(placeholder) || template.indexOf(placeholder) !== template.lastIndexOf(placeholder))
    throw new Error("Invalid manager template");
  signal.throwIfAborted();
  if (issuance && (!issuance.code || issuance.workbench.id !== item.id || issuance.pairing.status !== "issued" ||
    issuance.pairing.expectedGeneration !== item.bindingGeneration || !(Date.parse(issuance.pairing.expiresAt) > Date.now())))
    throw new Error("Pairing unavailable");
  const payload = {
    platform, workbench: item.id, name: item.name, os,
    ...(pairing && { pairing: pairing.id, code: issuance.code, expectedGeneration: pairing.expectedGeneration, expiresAt: pairing.expiresAt }),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const encoded = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const script = template.replace("@WORKBENCH_LANGUAGE@", language).replace(placeholder, encoded);
  return new File([script], managerFilename(item, os), { type: "application/octet-stream" });
}
