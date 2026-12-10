import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { applicationRoot, instancePath, pair, readIdentity, resumeIdentity } from "./instance/identity.mjs";
import { readRecord } from "./instance/storage.mjs";
import { localCommand } from "./supervisor/local-control.mjs";
import { encoded } from "./transport/platform.mjs";

const program = fileURLToPath(import.meta.url);

/** Receives the short pairing code through standard input and never writes it to disk. */
async function readCode() {
  const signal = AbortSignal.timeout(1000);
  const input = createInterface({ input: process.stdin });
  try {
    const result = await once(input, "line", { signal }).then(([line]) => line).catch(() => undefined);
    if (result !== undefined && !encoded(result, 32)) throw new Error("配对码无效。");
    return result;
  } finally { input.close(); }
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (!["pair", "resume", "status", "stop", "supervise", "self-check"].includes(action)) throw new Error("不支持的启动器操作。");
  if (action === "self-check") {
    await import("./supervisor/run.mjs");
    return;
  }
  const { values } = parseArgs({ args, strict: true, options: {
    platform: { type: "string" }, workbench: { type: "string" }, pairing: { type: "string" }, project: { type: "string" },
  } });
  const root = applicationRoot();
  const { platform, workbench, pairing, project } = values;
  const path = instancePath(root, platform, workbench);
  const controlPath = join(path, "run", "control.json");
  const awaitStop = async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const status = await localCommand(controlPath, "status");
      const lock = await readRecord(join(path, "run", "supervisor.lock")).catch(() => null);
      if (!status && !lock) return;
      await sleep(150);
    }
    throw new Error("工作台仍在停止，请稍后重试。");
  };
  if (action === "status") {
    const status = await localCommand(controlPath, action);
    if (status) console.log(status.revoked ? "平台已撤销此绑定。" :
      status.connected && status.dshState === "ready" ? "在线，DSH 已就绪。" : status.dshState === "failed" ? "DSH 启动失败。" : "正在连接。");
    else console.log(await readRecord(join(path, "config.json")) ? "工作台离线。" :
      await readRecord(join(path, "identity", "pending.json")) ? "等待配对。" : "该工作台尚未安装。");
    return;
  }
  if (action === "stop") {
    if (await localCommand(controlPath, action)) {
      await awaitStop();
      console.log("已停止所选工作台。");
    }
    else console.log("工作台已离线。");
    return;
  }
  if (action === "supervise") {
    const { supervise } = await import("./supervisor/run.mjs");
    await supervise(path, await readIdentity(path, platform, workbench));
    return;
  }
  let desired;
  if (action === "pair") {
    const releaseId = dirname(dirname(program)).split(/[\\/]/).at(-1);
    desired = await pair({ root, platform, workbench, pairing, code: await readCode(),
      projectDirectory: resolve(project ?? process.cwd()), releaseId });
  } else desired = await resumeIdentity(path, platform, workbench);
  const matches = (status) => status.bindingGeneration === desired.bindingGeneration && status.instanceId === desired.instanceId;
  const deadline = Date.now() + 50_000;
  let spawnAfter = 0;
  while (Date.now() < deadline) {
    const status = await localCommand(controlPath, "status");
    if (!status && Date.now() >= spawnAfter) {
      const runner = spawn(process.execPath, [program, "supervise", "--platform", platform, "--workbench", workbench],
        { detached: true, stdio: "ignore", windowsHide: true });
      runner.on("error", () => {});
      runner.unref();
      spawnAfter = Date.now() + 2000;
    }
    if (status && !matches(status)) {
      // A prior command can have activated a new key before its supervisor was stopped.
      desired = await readIdentity(path, platform, workbench);
      if (!matches(status)) {
        if (await localCommand(controlPath, "stop")) await awaitStop();
        continue;
      }
    }
    if (status?.revoked) throw new Error("平台已撤销此绑定，请在原工作台卡片重新绑定。");
    if (!status?.stopping && status?.dshState === "failed") throw new Error("DSH 未就绪。请在工作台上查看状态，或在本机停止后恢复。");
    if (status?.dshState === "ready" && status.connected) {
      console.log("已连接，可以关闭终端。");
      return;
    }
    await sleep(350);
  }
  throw new Error("绑定已保留。未能确认工作台在线，请在原电脑再次执行恢复命令。");
}

try { await main(); }
catch (error) {
  console.error(error instanceof Error && !error.code ? error.message : "本机启动器操作失败，请查看工作台状态后重试。");
  process.exitCode = 1;
}
