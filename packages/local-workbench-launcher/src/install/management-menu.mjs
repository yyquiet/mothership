// Downloaded and loaded from verified bytes. No imports from the install tree until a CLI is selected.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";

async function safeInstance(root, path) {
  const directories = [join(root, "instances"), dirname(path), path, join(path, "identity"), join(path, "run")];
  const files = ["launcher.json", "autostart.json", "config.json", "identity/active.json", "identity/pending.json",
    "run/control.json", "run/management.lock", "run/supervisor.lock"].map(file => join(path, file));
  for (const location of [...directories, ...files]) {
    try {
      const entry = await lstat(location);
      if (directories.includes(location) ? !entry.isDirectory() : !entry.isFile()) return false;
      // A lock can still have its temporary name after a crash. Locks are never written through.
      if (entry.isFile() && entry.nlink !== 1 && !(location.endsWith(".lock") && entry.nlink === 2)) return false;
      if (process.getuid && (entry.uid !== process.getuid() || entry.mode & 0o022)) return false;
    } catch (error) { if (error.code !== "ENOENT") return false; }
  }
  return true;
}

async function localRecord(file) {
  try {
    const entry = await lstat(file);
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > 8192) return;
    return JSON.parse(await readFile(file, "utf8"));
  } catch { return; }
}

async function installation(root, target) {
  if (!target || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(target.releaseId) ||
      target.executable !== process.execPath) return;
  const directory = join(root, "releases", target.releaseId);
  const program = join(directory, "src", "cli.mjs");
  if (program !== target.program) return;
  try {
    for (const file of [program, join(directory, ".installed"), join(directory, "src", "instance", "management.mjs")]) {
      if (!(await lstat(file)).isFile() || await realpath(file) !== file) return;
    }
    return { executable: process.execPath, program, releaseId: target.releaseId };
  } catch { return; }
}

// No shell, inherited terminal, or command-line credential. Discard uncaught errors from an incomplete install.
function invoke(root, { platform, workbench }, target, operation, options) {
  return new Promise(resolve => {
    const child = execFile(target.executable, [target.program, "manage", "--platform", platform, "--workbench", workbench], {
      env: { ...process.env, MOTHERSHIP_LOCAL_WORKBENCH_ROOT: root,
        PATH: dirname(target.executable) + delimiter + (process.env.PATH ?? "") },
      windowsHide: true, maxBuffer: 65536,
    }, (error, stdout) => {
      try {
        const result = JSON.parse(stdout);
        if (result?.ok === !error && (!error || error.code === 1)) return resolve(result);
      } catch { /* The caller must never replay an operation after an uncertain response. */ }
      resolve({ ok: false });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ operation, ...options }));
  });
}

function terminal() {
  const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG ||
    (process.platform === "linux" ? "" : Intl.DateTimeFormat().resolvedOptions().locale);
  const t = (zh, en) => /^en(?:$|[-_.@])/i.test(locale) ? en : zh;
  const reader = createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  async function ask(prompt) {
    process.stdout.write(prompt);
    return (await lines.next()).value?.trim();
  }
  const confirm = async (zh, en) => /^y(es)?$/i.test(await ask(t(zh, en) + " [y/N] "));
  return { t, ask, confirm, close: () => reader.close() };
}

// Never implicitly reuse an existing project, even when two platforms use the same name.
async function suggestedProject({ name, workbench }) {
  const parent = join(homedir(), "Mothership");
  const safe = name.replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/gu, "").replace(/^[.\s]+|[.\s]+$/g, "");
  const base = !safe || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(safe)
    ? "workbench-" + workbench.slice(0, 8) : safe;
  try {
    if (!(await lstat(parent)).isDirectory()) return;
  } catch (error) { if (error.code !== "ENOENT") return; }
  for (let n = 1; n <= 100; n++) {
    const path = join(parent, n === 1 ? base : base + "-" + n);
    try { await lstat(path); }
    catch (error) { return error.code === "ENOENT" ? path : undefined; }
  }
}

async function projectFolder({ t, ask, confirm }, input) {
  let suggested = await suggestedProject(input);
  for (;;) {
    if (suggested) console.log(t("默认项目目录  ", "Project directory (default)  ") + suggested);
    const value = await ask((suggested
      ? t("按回车使用默认目录，或输入已有文件夹的完整路径", "Press Enter for the default, or enter an existing folder’s full path")
      : t("项目目录（请输入完整路径，回车取消）", "Project directory (absolute path, Enter to cancel)")) + " > ");
    if (value === undefined) return;
    if (!value) {
      if (!suggested || !await confirm("创建此目录并开始绑定？", "Create this folder and pair?")) return;
      try {
        const parent = dirname(suggested);
        await mkdir(parent, { recursive: true, mode: 0o700 });
        if (!(await lstat(parent)).isDirectory()) throw new Error();
        // Exclusive mkdir also handles another window choosing the same name after our prompt.
        await mkdir(suggested, { mode: 0o700 });
        return suggested;
      } catch {
        console.log(t("无法创建默认目录，请指定已有文件夹。", "Could not create the default folder. Choose an existing one."));
        suggested = undefined;
        continue;
      }
    }
    const folder = value.replace(/^"(.+)"$/, "$1");
    if (isAbsolute(folder) && !/\p{Cc}/u.test(folder) && (await stat(folder).catch(() => null))?.isDirectory()) {
      console.log(resolve(folder));
      if (await confirm("允许工作台使用此目录并开始绑定？", "Allow this workspace to use this folder and pair?")) return resolve(folder);
      return;
    }
    console.log(t("请输入已有文件夹的完整路径。", "Enter the absolute path to an existing folder."));
  }
}

function printState(t, state, details = false) {
  const unknown = t("未知", "Unknown");
  const processState = state.running === true ? t("运行中", "Running") : state.running === false ? t("已停止", "Stopped") : unknown;
  const connection = state.connected === true ? t("已连接", "Connected") : state.connected === false ? t("未连接", "Disconnected") : unknown;
  console.log(t("本机进程  ", "Local process  ") + processState + (state.running ? " · " + connection : ""));
  if (details) {
    const dsh = { ready: t("就绪", "Ready"), starting: t("正在启动", "Starting"), failed: t("启动失败", "Failed") };
    console.log("DSH  " + (dsh[state.dsh] ?? unknown));
    console.log(t("启动器版本  ", "Launcher version  ") + (state.version ?? unknown));
    if (state.message) console.log(state.message);
  }
}

async function interact({ root, input, online, prepare }, ui) {
  const { t, ask, confirm } = ui;
  const { platform, workbench, name, pairing, code, expectedGeneration, expiresAt } = input;
  console.log("\n" + t("工作台管理", "Manage workspace") + " · " + name + "\n" + t("平台  ", "Platform  ") + platform);
  const hash = createHash("sha256").update(platform).digest("hex");
  const path = join(root, "instances", hash, workbench);
  if (!await safeInstance(root, path)) {
    console.log(t("请检查工作台数据目录、权限和异常链接。", "Check the workspace data directory, permissions and unexpected links."));
    return;
  }
  const canonical = await realpath(root);
  const record = await localRecord(join(path, "launcher.json"));
  const config = await localRecord(join(path, "config.json"));
  const pending = await lstat(join(path, "identity", "pending.json")).catch(() => null);
  const valid = () => pairing && Date.parse(expiresAt) > Date.now();
  const repair = t("请联网后重新打开以准备或修复本机启动器。", "Connect to the platform and reopen to install or repair the local launcher.");
  const rebind = t("请在原电脑核对数据目录（包括 MOTHERSHIP_LOCAL_WORKBENCH_ROOT），或回控制台重新绑定。",
    "Check the data directory on the original computer (including MOTHERSHIP_LOCAL_WORKBENCH_ROOT), or rebind in the console.");
  const expired = t("配对码已过期，请回控制台重新生成并下载。", "The pairing code expired. Generate and download a new file in the console.");
  if (!config && !pending && !record && !valid()) {
    console.log(pairing ? expired : rebind);
    return;
  }
  async function prepareTarget() {
    console.log(t("正在准备启动器…", "Preparing the launcher…"));
    const next = await prepare();
    const verified = await installation(canonical, { ...next, program: await realpath(next.program) });
    if (!verified) throw new Error();
    return verified;
  }
  let target = record?.format === 1 && await installation(canonical, record);
  if (!target && record?.previous?.format === 1 && record.previous.instanceId === record.instanceId) {
    target = await installation(canonical, record.previous);
  }
  const fromRecord = !!target;
  if (!target) {
    if (!online) { console.log(repair); return; }
    try { target = await prepareTarget(); }
    catch { console.log(repair); return; }
  }
  // Refresh this snapshot only when this window has successfully started the selected
  // release. Inspecting another window's status must not authorize our stale CLI.
  let confirmedRelease = record?.releaseId ?? null;
  const call = (operation, options, selected = target) =>
    invoke(root, input, selected, operation, { offline: !online, confirmedRelease, ...options });
  const report = result => {
    if (result.message) console.log(result.message);
    else if (!result.ok) console.log(repair);
  };
  let state = await call("inspect");
  if (fromRecord && (!state.ok || state.instanceId !== record.instanceId)) {
    if (!online) { console.log(repair); return; }
    try { target = await prepareTarget(); }
    catch { console.log(repair); return; }
    state = await call("inspect");
  }
  if (!state.ok) { report(state); return; }
  let allowReplacement = true;
  if (state.pending && online) {
    const result = await call("recover");
    if (!result.ok) {
      report(result);
      // Keep unresolved receipts intact on transport errors. Only an explicit, different
      // replacement authorisation may supersede a definitively stale receipt.
      allowReplacement = result.staleReceipt && expectedGeneration > 0 && state.pending !== pairing && valid();
      if (!allowReplacement && !state.instanceId) return;
    } else {
      state = await call("inspect");
      if (!state.ok) { report(state); return; }
    }
  }
  async function launch(operation, selected) {
    console.log(t("正在启动本地工作台…", "Starting the local workspace…"));
    const result = await call(operation, { instanceId: state.instanceId }, selected);
    report(result);
    if (result.revoked) console.log(rebind);
    if (result.ready) confirmedRelease = selected.releaseId;
    if (result.ok && result.ask) {
      for (;;) {
        const answer = await ask(t("是否在登录电脑时启动此工作台？[Y/n] ", "Start this workspace when you sign in? [Y/n] "));
        if (answer === undefined) break;
        if (!/^(?:y|yes|n|no)?$/i.test(answer)) continue;
        report(await call("answer", { instanceId: result.instanceId, answer: !/^n/i.test(answer) }, selected));
        break;
      }
    }
    return result;
  }

  const replace = allowReplacement && expectedGeneration > 0 && state.pairing !== pairing && valid() &&
    (!state.instanceId || state.generation <= expectedGeneration);
  if (!state.instanceId || (online && replace)) {
    if (!online) { console.log(t("首次绑定或恢复配对需要联网。", "Connect to the platform to pair or recover pairing.")); return; }
    if (!valid()) { console.log(pairing ? expired : rebind); return; }
    if (replace) {
      console.log(t("将替换此工作台的原设备，原设备将断开。当前绑定代次 ", "This replaces the original device and disconnects it. Binding generation ") + expectedGeneration);
      if (!await confirm("确认更换设备？", "Replace this device?")) return;
    }
    // The original project was confirmed before the pending key was written. A fresh
    // folder selection would be misleading because the receipt refers to that key.
    const continuing = state.pending === pairing;
    const project = continuing ? undefined : await projectFolder(ui, input);
    if (!continuing && !project) return;
    const paired = await call("pair", { pairing, code, project, expectedGeneration, expiresAt,
      confirmedInstance: state.instanceId ?? null, confirmedPending: state.redemptionId ?? null });
    if (!paired.ok) { report(paired); return; }
    console.log(t("已绑定本机。", "This computer is paired."));
    state = await call("inspect");
    if (!state.ok || !state.instanceId) { report(state); return; }
    const result = await launch("start", target);
    if (result.ok || result.revoked) return;
    state = await call("inspect");
    if (state.running === false) console.log(t("已保留绑定，可选择 1 再次启动。", "Binding saved. Select 1 to start again."));
    else if (state.running) console.log(t("已保留绑定，可选择 3 重启。", "Binding saved. Select 3 to restart."));
  }

  while (state.ok && state.instanceId) {
    printState(t, state);
    const signIn = state.autostart === true ? t("开启", "On") : state.autostart === false ? t("关闭", "Off") : t("未知", "Unknown");
    console.log(t("1. 启动\n2. 停止", "1. Start\n2. Stop"));
    console.log(online ? t("3. 重启并更新", "3. Restart and update") : t("3. 重启（使用本机版本）", "3. Restart (local version)"));
    console.log(t("4. 登录时启动", "4. Start at sign-in") + " (" + signIn + ")");
    console.log(t("5. 查看运行状态\n0. 退出", "5. View status\n0. Exit"));
    const choice = await ask(t("请选择操作 > ", "Choose an action > "));
    if (choice === undefined || choice === "0") return true;
    if (!/^[1-5]$/.test(choice)) continue;
    if (choice === "1" && (await launch("start", target)).revoked) return;
    if (choice === "4") report(await call("toggle", { instanceId: state.instanceId }));
    if (choice === "2" || choice === "3") {
      let candidate = target;
      if (choice === "3" && online) {
        try { candidate = await prepareTarget(); }
        catch {
          if (!await confirm("新版准备失败。改为使用本机版本重启？", "Preparation failed. Restart with the local version?")) continue;
        }
      }
      if (!await confirm("操作会中断任务，请先保存工作。继续？", "This interrupts running tasks. Save your work first. Continue?")) continue;
      if (choice === "2") report(await call("stop", { instanceId: state.instanceId }));
      else {
        const result = await launch("restart", candidate);
        if (result.revoked) return;
        if (result.ok) target = candidate;
        else if (result.stopped && candidate.releaseId !== target.releaseId &&
            await confirm("用原版本启动？", "Start with the previous version?")) {
          if ((await launch("start", target)).revoked) return;
        }
      }
    }
    state = await call("inspect");
    if (choice === "5") printState(t, state, true);
  }
  if (!state.ok) report(state);
  else console.log(rebind);
}

/** Run once after the loader has checked the file payload, platform and menu bytes. */
export async function runMenu(options) {
  const ui = terminal();
  try {
    if (!await interact(options, ui)) await ui.ask(ui.t("按回车键退出。", "Press Enter to exit."));
  } finally { ui.close(); }
}
