import { ContractError, maxBytes, unpack } from "@mothership/console-sdk";
import { permissionCatalog } from "@mothership/authorization";
import { parseBrand } from "@mothership/ui/brand";
import { resourceDeclarationSchema } from "@mothership/extension-resources";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { ExtensionError } from "../types";
import { organizationEntry } from "./operations";

const path = (digest: string) => "console-extensions/" + digest + ".zip";
const invalid = (message: string) => new ExtensionError(422, message);
/** Parse without executing the plugin. The SDK validates structure and the host validates service contracts. */
export function inspect(bytes: Uint8Array) {
  let archive;
  try {
    archive = unpack(bytes);
  } catch (error) {
    if (error instanceof ContractError) throw new ExtensionError(422, error.message, error.location, "EXTENSION_CONTRACT_INVALID");
    throw new ExtensionError(422, "无效扩展包，请从源码重新构建", "extension.zip", "EXTENSION_CONTRACT_INVALID");
  }
  const { manifest: m } = archive;
  const reject = (location: string, reason: string) => new ExtensionError(422, reason, location, "EXTENSION_CONTRACT_INVALID");
  if (m.appearance && !parseBrand(m.appearance)) throw reject("appearance", "品牌配置无效");
  if (m.directory && Object.keys(m.config).length) throw reject("config", "目录包不支持在线配置");
  for (const { feature, ...declaration } of m.resources)
    if (!resourceDeclarationSchema.safeParse(declaration).success) throw reject("resources." + declaration.key, "无效的工具声明");
  for (const item of [...m.pages, ...m.slots, ...m.operations]) {
    if (item.requires.some((k) => !permissionCatalog.some((p) => p.key === k && !p.requiresGrant &&
      (p.scopes.length === 1 || (organizationEntry(item) && p.scopes.includes("organization") && !p.scopes.includes("self"))))))
      throw reject(item.key + ".requires", "只允许当前范围内已登记且不依赖资源归属或授权的动作");
  }
  return { ...archive, digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
}

/** Reject oversized or replaced objects before any module is evaluated. */
export async function readArchive(store: ObjectStore | null, digest: string) {
  if (!store) throw new ExtensionError(503, "未配置对象存储");
  const { body, metadata } = await store.read(path(digest));
  const reader = body.getReader();
  const bytes = new Uint8Array(Math.min(maxBytes, metadata.size));
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) throw invalid("归档摘要不符");
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== metadata.size || new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== digest)
    throw invalid("归档摘要不符");
  return inspect(bytes);
}

/** A confirmation names the exact bytes previously inspected by the administrator. */
export async function saveArchive(store: ObjectStore | null, bytes: Uint8Array, digest: string) {
  if (!store) throw new ExtensionError(503, "未配置对象存储");
  if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== digest) throw invalid("确认摘要不匹配");
  await store.put(path(digest), bytes, { size: bytes.length, contentType: "application/zip" });
  await readArchive(store, digest);
}

/** Only a confirmed missing or corrupt ZIP may be replaced. Leave existing archives alone on storage outages. */
export async function verifyOrRepairArchive(store: ObjectStore | null, bytes: Uint8Array, digest: string) {
  try {
    await readArchive(store, digest);
  } catch (error) {
    if (
      (error instanceof ObjectStoreError && error.code === "missing") ||
      (error instanceof ExtensionError && error.status === 422)
    ) {
      await saveArchive(store, bytes, digest).catch(() => {
        throw new ExtensionError(503, "恢复扩展包失败，请检查对象存储");
      });
      return;
    }
    throw new ExtensionError(503, "验证已有扩展包失败，请检查对象存储");
  }
}

/** ObjectStore deletion is idempotent, including a retry after an interrupted cleanup. */
export async function removeArchive(store: ObjectStore | null, digest: string) {
  if (!store) throw new ExtensionError(503, "未配置对象存储");
  await store.delete(path(digest));
}
