import { maxBytes, unpack } from "@mothership/console-sdk";
import { permissionCatalog } from "@mothership/authorization";
import { parseBrand } from "@mothership/ui/brand";
import { resourceDeclarationSchema } from "@mothership/extension-resources";
import type { ObjectStore } from "@mothership/oss";
import { ExtensionError } from "../types";

const path = (digest: string) => "console-extensions/" + digest + ".zip";
const invalid = (message: string) => new ExtensionError(422, message);
/** Parse without executing the plugin. The SDK validates structure and the host validates service contracts. */
export function inspect(bytes: Uint8Array) {
  let archive;
  try {
    archive = unpack(bytes);
  } catch (error) {
    const message =
      error instanceof Error && /^(SDK |缺少扩展点 |入口必须)/.test(error.message) ? error.message : "无效扩展包，请用对应 SDK 打包";
    throw invalid(message);
  }
  const { manifest: m } = archive;
  if (m.appearance && !parseBrand(m.appearance)) throw invalid("品牌配置无效");
  if (m.directory && Object.keys(m.config).length) throw invalid("目录包不支持在线配置");
  for (const declaration of m.resources)
    if (!resourceDeclarationSchema.safeParse(declaration).success) throw invalid("无效的工具声明");
  for (const item of [...m.pages, ...m.slots, ...m.operations]) {
    if (item.requires.some((k) => !permissionCatalog.some((p) => p.key === k && !p.requiresGrant && p.scopes.length === 1)))
      throw invalid("只允许已登记的平台动作");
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
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== metadata.size || new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== digest) throw invalid("归档摘要不符");
  return inspect(bytes);
}

/** A confirmation names the exact bytes previously inspected by the administrator. */
export async function saveArchive(store: ObjectStore | null, bytes: Uint8Array, digest: string) {
  if (!store) throw new ExtensionError(503, "未配置对象存储");
  if (inspect(bytes).digest !== digest) throw invalid("确认摘要不匹配");
  await store.put(path(digest), bytes, { size: bytes.length, contentType: "application/zip" });
  const { manifest } = await readArchive(store, digest);
  return { manifest, digest };
}
