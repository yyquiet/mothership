import { expect, test } from "bun:test";
import { localWorkbenchCommand } from "../local-workbench-command";

const platform = "https://console.example:8443";
const workbench = "1d45cc50-4252-4f84-8b89-bdf9c7411ddb";
const pairing = "83f2be24-a0fb-4d9d-922a-242fa892fa11";
const code = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

test("POSIX enrollment downloads the platform bootstrap and preserves the binding arguments", () => {
  const command = localWorkbenchCommand({ platform, workbench, os: "linux", action: "pair", pairing, code });
  expect(command).toBe("curl -fsSL 'https://console.example:8443/downloads/local-workbench/v1/bootstrap.sh' | sh -s -- pair --platform 'https://console.example:8443' --workbench '1d45cc50-4252-4f84-8b89-bdf9c7411ddb' --pairing '83f2be24-a0fb-4d9d-922a-242fa892fa11' --code 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'");
});

test("Windows strips the script BOM before parsing and preserves pairing arguments", () => {
  const command = localWorkbenchCommand({ platform, workbench, os: "windows", action: "pair", pairing, code });
  expect(command).toBe(`& ([ScriptBlock]::Create((Invoke-RestMethod '${platform}/downloads/local-workbench/v1/bootstrap.ps1').TrimStart([char]0xFEFF))) -Action pair -Platform '${platform}' -Workbench '${workbench}' -Pairing '${pairing}' -Code '${code}'`);
});

test("Windows restoration uses PowerShell and the original workstation without a pairing secret", () => {
  expect(localWorkbenchCommand({ platform, workbench, os: "windows", action: "resume" }))
    .toBe("& ([ScriptBlock]::Create((Invoke-RestMethod 'https://console.example:8443/downloads/local-workbench/v1/bootstrap.ps1').TrimStart([char]0xFEFF))) -Action resume -Platform 'https://console.example:8443' -Workbench '1d45cc50-4252-4f84-8b89-bdf9c7411ddb'");
});

test("refuses unrelated protocols and values that would escape the copied command", () => {
  const pair = { platform, workbench, os: "macos", action: "pair", pairing, code } as const;
  expect(() => localWorkbenchCommand({ ...pair, platform: "ftp://console.example" })).toThrow();
  expect(() => localWorkbenchCommand({ ...pair, platform: "https://console.example/?q='&no" })).toThrow();
  expect(() => localWorkbenchCommand({ ...pair, code: "'; throw 'x" })).toThrow();
  expect(() => localWorkbenchCommand({ ...pair, workbench: " `whoami` " })).toThrow();
});

test("an explicitly served HTTP console generates lifecycle commands for shell and PowerShell", () => {
  const origin = "http://192.168.1.20:5173";
  for (const os of ["macos", "linux", "windows"] as const) {
    for (const action of ["stop", "resume"] as const) {
      const command = localWorkbenchCommand({ platform: origin, workbench, os, action });
      const args = os === "windows"
        ? `.ps1').TrimStart([char]0xFEFF))) -Action ${action} -Platform '${origin}' -Workbench '${workbench}'`
        : `.sh' | sh -s -- ${action} --platform '${origin}' --workbench '${workbench}'`;
      expect(command).toContain(origin + "/downloads/local-workbench/v1/bootstrap" + args);
    }
  }
});

test("one sign-in command works for all systems without secrets or arbitrary actions", () => {
  for (const os of ["windows", "macos", "linux"] as const) {
    const input = { platform, workbench, os, action: "toggle-autostart" } as const;
    const cmd = localWorkbenchCommand(input);
    expect(cmd).toContain(os === "windows" ? "-Action toggle-autostart " : "-- toggle-autostart ");
    expect(cmd).not.toMatch(/code|pairing/i);
    expect(cmd).toContain(workbench);
    expect(() => localWorkbenchCommand({ ...input, action: "invalid" as "resume" })).toThrow();
    expect(() => localWorkbenchCommand({ ...input, os: "invalid" as "linux" })).toThrow();
  }
});
