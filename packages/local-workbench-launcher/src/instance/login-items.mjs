import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

// The instance lock serializes our own writers. Refuse another user's file, symlinks
// and unrelated definitions, including ones copied from another workbench.
async function ownedFile(path, uid, header) {
  const stat = await lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return false;
  if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o022) || stat.size > 131072 ||
      !(await readFile(path, "utf8")).startsWith(header)) throw new Error();
  return true;
}

async function publish(path, contents, exists) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, contents, { flag: "wx", mode: 0o600 });
    if (exists) await rename(temp, path);
    else await link(temp, path); // atomic creation without replacing a concurrent registration
  } finally { await unlink(temp).catch(() => {}); }
}

async function linux({ name, argv, run, config, uid }, target) {
  const unit = name + ".service";
  const path = join(config, "systemd", "user", unit);
  const header = "# Mothership " + name + "\n";
  const exists = await ownedFile(path, uid, header);
  const ctl = (...args) => run("systemctl", ["--user", ...args, unit]);
  // A missing unit can produce a nonzero exit. Query a standard user target too
  // so that a failed systemctl command is never mistaken for a missing item.
  const status = await ctl("list-unit-files", "--no-legend", "--no-pager", "--full", "basic.target");
  const rows = status.split("\n").map(line => line.trim().split(/\s+/));
  if (!rows.some(([file]) => file === "basic.target")) throw new Error();
  const row = rows.find(([file]) => file === unit);
  const state = row?.[1];
  if (exists ? !["enabled", "disabled"].includes(state) : row) throw new Error();
  if (target === undefined) return state === "enabled";
  if (target) {
    // systemd rejects quotes in the executable itself. Pass Node as data to env,
    // which treats '=' in its first operand as an assignment. ':' keeps '$' literal.
    if (argv[0].includes("=")) throw new Error();
    const command = ":/usr/bin/env " + argv.map(arg => JSON.stringify(arg).replaceAll("%", "%%")).join(" ");
    await publish(path, header + "[Unit]\nDescription=Mothership local workbench\n\n" +
      "[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=" + command +
      "\n\n[Install]\nWantedBy=default.target\n", exists);
    await ctl("enable");
  } else if (exists) {
    await ctl("disable");
    await unlink(path);
  }
}

function xml(value) {
  if ([...value].some(char => char < " " && !"\t\n\r".includes(char))) throw new Error();
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\r", "&#13;");
}

async function mac({ name, argv, run, home, uid }, target) {
  const label = "com.mothership." + name;
  const path = join(home, "Library", "LaunchAgents", label + ".plist");
  const header = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n' +
    "<key>Label</key><string>" + label + "</string>\n";
  const exists = await ownedFile(path, uid, header);
  const domain = "gui/" + uid;
  const ctl = (...args) => run("/bin/launchctl", args);
  const status = await ctl("print-disabled", domain);
  if (!/^disabled services\s*=\s*\{[^}]*\}$/.test(status)) throw new Error();
  const override = status.split("\n").find(line => line.includes('"' + label + '"'));
  const state = override?.match(/=>\s*(disabled|enabled|true|false)\s*;?\s*$/)?.[1];
  if (override && !state) throw new Error();
  const disabled = state === "disabled" || state === "true";
  if (target === undefined) return exists && !disabled;
  // launchd reads this file on the next GUI login. Never bootstrap/bootout a running session.
  if (target) {
    await publish(path, header + "<key>ProgramArguments</key><array>\n" +
      argv.map(arg => "<string>" + xml(arg) + "</string>").join("\n") +
      "\n</array>\n<key>RunAtLoad</key><true/>\n<key>AbandonProcessGroup</key><true/>\n</dict></plist>\n", exists);
    if (disabled) await ctl("enable", domain + "/" + label);
  } else if (exists) await unlink(path);
}

// Task Scheduler expands environment references. Keep all user paths in encoded
// data, and create Node without a console even in an interactive logon session.
function hiddenCommand([executable, ...args]) {
  if (args.some(arg => arg.includes('"'))) throw new Error();
  const quoted = args.map(arg => '"' + arg.replace(/\\+$/, end => end + end) + '"').join(" ");
  const data = Buffer.from(JSON.stringify({ executable, args: quoted })).toString("base64");
  return Buffer.from(`
$ErrorActionPreference = 'Stop'
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}')) | ConvertFrom-Json
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $data.executable
$start.Arguments = $data.args
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$child = [Diagnostics.Process]::Start($start)
$child.WaitForExit()
exit $child.ExitCode`, "utf16le").toString("base64");
}

const scheduler = String.raw`
$ErrorActionPreference = 'Stop'
$user = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $user.User.Value
# Task Scheduler may return a bare account name even when registered by SID.
# Resolve each field independently. Never trust a short name by string alone.
function Test-CurrentUser([string]$account) {
  if ($account -eq $sid) { return $true }
  if ([string]::IsNullOrWhiteSpace($account)) { return $false }
  $resolved = [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier])
  return $resolved.Value -eq $sid
}
$name = "$env:MS_LOGIN_NAME-$sid"
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$folder = $service.GetFolder('\')
$task = $null
try { $task = $folder.GetTask($name) }
catch { if ($_.Exception.GetBaseException().HResult -ne -2147024894) { throw } }
if ($task) {
  $old = $task.Definition
  if ($old.RegistrationInfo.Description -ne $name -or !(Test-CurrentUser $old.Principal.UserId) -or
      $old.Triggers.Count -ne 1 -or $old.Triggers.Item(1).Type -ne 9 -or
      !(Test-CurrentUser $old.Triggers.Item(1).UserId)) { throw 'ownership' }
}
if ($env:MS_LOGIN_ACTION -eq 'read') {
  if ($task -and $task.Enabled -and $old.Triggers.Item(1).Enabled) { 'enabled' } else { 'disabled' }
} elseif ($env:MS_LOGIN_ACTION -eq 'remove') {
  if ($task) { $folder.DeleteTask($name, 0) }
} else {
  $job = $service.NewTask(0)
  $job.RegistrationInfo.Description = $name
  $job.Principal.UserId = $sid
  $job.Principal.LogonType = 3
  $job.Principal.RunLevel = 0
  $trigger = $job.Triggers.Create(9)
  $trigger.UserId = $sid
  $job.Settings.DisallowStartIfOnBatteries = $false
  $job.Settings.StopIfGoingOnBatteries = $false
  $action = $job.Actions.Create(0)
  $action.Path = "$PSHOME\powershell.exe"
  $action.Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $env:MS_LOGIN_COMMAND"
  $flags = if ($task) { 4 } else { 2 }
  $null = $folder.RegisterTaskDefinition($name, $job, $flags, $sid, $null, 3)
}`;

async function windows({ name, argv, run }, target) {
  const result = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", scheduler], {
    MS_LOGIN_NAME: name, MS_LOGIN_ACTION: target === undefined ? "read" : target ? "enable" : "remove",
    MS_LOGIN_COMMAND: target ? hiddenCommand(argv) : "",
  });
  if (target === undefined) {
    if (!["enabled", "disabled"].includes(result)) throw new Error();
    return result === "enabled";
  }
}

/** Operates only on the user's next login. The caller holds the instance lock and verifies writes. */
export function loginItem({ path, root, platform, workbench, program, executable, instanceId }, system = {}) {
  const home = system.home ?? homedir();
  const config = system.config ?? process.env.XDG_CONFIG_HOME;
  const options = {
    name: "mothership-workbench-" + createHash("sha256").update(path).digest("hex").slice(0, 32),
    argv: [executable, program, "login", "--platform", platform, "--workbench", workbench, "--instance", instanceId, "--root", root],
    home, uid: system.uid ?? process.getuid?.(), config: config && isAbsolute(config) ? config : join(home, ".config"),
    async run(file, args, env) {
      const result = await (system.execute ?? execute)(file, args, {
        windowsHide: true, timeout: 15000, env: { ...process.env, LC_ALL: "C", ...env },
      });
      return result.stdout.trim();
    },
  };
  const adapter = { linux, darwin: mac, win32: windows }[system.os ?? process.platform];
  async function apply(target) {
    try { return await adapter(options, target); }
    catch { throw new Error("Login item unavailable"); }
  }
  return { enabled: () => apply(), set: target => apply(target) };
}
