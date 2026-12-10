import { createHash, createPublicKey, createPrivateKey, randomUUID, generateKeyPairSync } from "node:crypto";
import { stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { acquireLock, readRecord, writePrivate } from "./storage.mjs";
import { encoded, generation, platformClient, platformOrigin, proof, uuid } from "../transport/platform.mjs";

/** Resolves the current user's private application data root. */
export function applicationRoot() {
  const custom = process.env.MOTHERSHIP_LOCAL_WORKBENCH_ROOT;
  if (custom) {
    if (!isAbsolute(custom)) throw new Error("The local workbench data root must be an absolute path.");
    return resolve(custom);
  }
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Mothership", "LocalWorkbenches");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "Mothership", "LocalWorkbenches");
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "mothership", "local-workbenches");
}

/** Scopes all device state to the canonical platform origin and stable workbench id. */
export function instancePath(root, platform, workbench) {
  if (!uuid(workbench)) throw new Error("Invalid workbench id.");
  return join(root, "instances", createHash("sha256").update(platformOrigin(platform)).digest("hex"), workbench);
}

function valid(value, platform, workbench) {
  if (!value || value.format !== 1 || value.platformOrigin !== platform || value.workbenchId !== workbench ||
      !isAbsolute(value.projectDirectory ?? "") || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(value.releaseId ?? "") ||
      !uuid(value.pairingId) || !uuid(value.redemptionId) || !encoded(value.publicKey, 44) || !encoded(value.privateKey, 48)) return false;
  try {
    const key = createPrivateKey({ key: Buffer.from(value.privateKey, "base64url"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "ed25519" &&
      createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64url") === value.publicKey;
  } catch { return false; }
}

/** Loads the atomically promoted config and device key, or directs the user to rebind. */
export async function readIdentity(path, platform, workbench) {
  const value = await readRecord(join(path, "identity", "active.json"));
  if (!valid(value, platform, workbench) || !generation(value.bindingGeneration) || !uuid(value.instanceId))
    throw new Error("找不到有效的本机绑定。请在原工作台卡片上重新绑定。");
  return value;
}

async function withPairLock(path, task) {
  const release = await acquireLock(join(path, "identity", "pair.lock"));
  if (!release) throw new Error("该工作台已有配对操作，请稍后重试。");
  try { return await task(); }
  finally { await release(); }
}

async function recover(platform, call, pending) {
  try { return await call("/pairings/recover", await proof(platform, call, "recover", pending)); }
  catch (error) {
    if (error.code === "REDEMPTION_NOT_FOUND") return null;
    throw error;
  }
}

async function activate(path, pendingPath, pending, binding, active) {
  if (binding.workbenchId !== pending.workbenchId || !generation(binding.bindingGeneration) || !uuid(binding.instanceId) ||
      active && binding.bindingGeneration <= active.bindingGeneration)
    throw new Error("平台返回了无效的绑定。");
  const result = { ...pending, bindingGeneration: binding.bindingGeneration, instanceId: binding.instanceId };
  // The identity record is the activation point. The projection never contains the key.
  await writePrivate(join(path, "config.json"), {
    format: 1, platformOrigin: result.platformOrigin, workbenchId: result.workbenchId,
    bindingGeneration: result.bindingGeneration, projectDirectory: result.projectDirectory, releaseId: result.releaseId,
  });
  await writePrivate(join(path, "identity", "active.json"), result);
  await unlink(pendingPath);
  return result;
}

/** Recovers a committed pending binding without a pairing code or replacing a still-current binding. */
export async function resumeIdentity(path, platform, workbench, request = fetch) {
  return withPairLock(path, async () => {
    const active = await readIdentity(path, platform, workbench).catch(() => null);
    const pendingPath = join(path, "identity", "pending.json");
    const pending = await readRecord(pendingPath);
    if (valid(pending, platform, workbench)) {
      if (active?.redemptionId === pending.redemptionId) {
        // The prior process finished activation and exited before it could clean up the receipt.
        await unlink(pendingPath);
        return active;
      }
      const binding = await recover(platform, platformClient(platform, request), pending);
      if (binding) return activate(path, pendingPath, pending, binding, active);
    }
    if (active) return active;
    throw new Error(pending ? "尚未完成配对，请使用工作台发出的配对命令。" :
      "找不到有效的本机绑定。请在原工作台卡片上重新绑定。");
  });
}

/** Writes the key and redemption id before submitting a pair proof, allowing response-loss recovery. */
export async function pair({ root, platform, workbench, pairing, code, projectDirectory, releaseId }, request = fetch) {
  if (!uuid(pairing) || (code !== undefined && !encoded(code, 32))) throw new Error("配对参数无效。");
  const path = instancePath(root, platform, workbench);
  return withPairLock(path, async () => {
    const active = await readIdentity(path, platform, workbench).catch(() => null);
    if (active?.pairingId === pairing) return active;
    const pendingPath = join(path, "identity", "pending.json");
    let pending = await readRecord(pendingPath);
    if (pending?.pairingId !== pairing) pending = null;
    if (pending && !valid(pending, platform, workbench)) throw new Error("本机待配对记录无效，请重新签发配对命令。");
    const call = platformClient(platform, request);
    let binding = pending ? await recover(platform, call, pending) : null;
    if (!binding) {
      if (!code) throw new Error("尚未完成配对，请使用工作台发出的配对命令。");
      if (!pending) {
        const directory = resolve(projectDirectory);
        if (!(await stat(directory)).isDirectory()) throw new Error("项目路径必须是目录。");
        const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
          publicKeyEncoding: { type: "spki", format: "der" },
          privateKeyEncoding: { type: "pkcs8", format: "der" },
        });
        pending = { format: 1, platformOrigin: platform, workbenchId: workbench, pairingId: pairing,
          projectDirectory: directory, releaseId, redemptionId: randomUUID(),
          privateKey: privateKey.toString("base64url"), publicKey: publicKey.toString("base64url") };
        if (!valid(pending, platform, workbench)) throw new Error("本机配对参数无效。");
        await writePrivate(pendingPath, pending);
      }
      binding = await call("/pairings/redeem", { ...await proof(platform, call, "pair", pending), code }, pending.redemptionId);
    }
    return activate(path, pendingPath, pending, binding, active);
  });
}
