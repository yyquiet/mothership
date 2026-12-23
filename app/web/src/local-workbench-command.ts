import { MessageError } from "@mothership/ui/i18n";
type Command = {
  platform: string;
  workbench: string;
  os: "windows" | "macos" | "linux";
} & ({ action: "resume" | "stop" | "toggle-autostart" } | { action: "pair"; pairing: string; code: string });

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const pairingCode = /^[\w-]{43}$/;

/** Builds a literal command from a canonical console origin and validated identifiers. */
export function localWorkbenchCommand(input: Command): string {
  const { platform, workbench, os, action } = input;
  if (!["windows", "macos", "linux"].includes(os) || !["pair", "resume", "stop", "toggle-autostart"].includes(action) ||
      !/^https?:\/\/[a-z\d.:[\]-]+$/.test(platform) || new URL(platform).origin !== platform ||
      !uuid.test(workbench) || (action === "pair" && (!uuid.test(input.pairing) || !pairingCode.test(input.code))))
    throw new MessageError("console.invalidPlatformAddressOrPairingCredentials");

  const download = platform + "/downloads/local-workbench/v1/bootstrap";
  if (os === "windows") {
    const pair = action === "pair" ? ` -Pairing '${input.pairing}' -Code '${input.code}'` : "";
    // Invoke-RestMethod can leave the UTF-8 BOM attached to the first token, param.
    return `& ([ScriptBlock]::Create((Invoke-RestMethod '${download}.ps1').TrimStart([char]0xFEFF))) -Action ${action} -Platform '${platform}' -Workbench '${workbench}'${pair}`;
  }
  const pair = action === "pair" ? ` --pairing '${input.pairing}' --code '${input.code}'` : "";
  return `curl -fsSL '${download}.sh' | sh -s -- ${action} --platform '${platform}' --workbench '${workbench}'${pair}`;
}
