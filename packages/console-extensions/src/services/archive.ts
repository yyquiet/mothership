import { maxBytes, unpack, verifyThemeAssets } from "@mothership/console-sdk";
import { permissionCatalog } from "@mothership/authorization";
import { parseBrand } from "@mothership/ui/brand";
import { resourceDeclarationSchema } from "@mothership/extension-resources";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { loadError, packageError } from "../errors";
import { ExtensionError } from "../types";
import { organizationEntry } from "./operations";

const path = (digest: string) => "console-extensions/" + digest + ".zip";
/** Parse without executing the plugin. The SDK validates structure and the host validates service contracts. */
export function inspect(bytes: Uint8Array) {
  let archive;
  try {
    archive = unpack(bytes);
  } catch (error) {
    throw packageError(error);
  }
  const { manifest: m } = archive;
  if (m.appearance && !parseBrand(m.appearance)) throw loadError(422, "EXTENSION_BRAND_INVALID");
  if (m.directory && Object.keys(m.config).length) throw loadError(422, "EXTENSION_DIRECTORY_CONFIG_UNSUPPORTED");
  for (const { feature, ...declaration } of m.resources)
    if (!resourceDeclarationSchema.safeParse(declaration).success) throw loadError(422, "EXTENSION_TOOL_INVALID");
  for (const item of [...m.pages, ...m.slots, ...m.operations, ...Object.values(m.services?.provides ?? {}), ...Object.values(m.services?.consumes ?? {})]) {
    if (item.requires?.some((k) => !permissionCatalog.some((p) => p.key === k && !p.requiresGrant &&
      (p.scopes.length === 1 || (organizationEntry({ access: item.access, requires: [] }) && p.scopes.includes("organization") && !p.scopes.includes("self"))))))
      throw loadError(422, "EXTENSION_PERMISSION_INVALID");
  }
  return { ...archive, digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
}

/** Both upload and cold activation must decode the same validated artifact. */
export async function inspectArchive(bytes: Uint8Array) {
  const archive = inspect(bytes);
  try { await verifyThemeAssets(archive.manifest.theme); }
  catch (error) { throw packageError(error); }
  return archive;
}

/** Reject oversized or replaced objects before any module is evaluated. */
async function readArchiveBytes(store: ObjectStore | null, digest: string) {
  if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
  const { body, metadata } = await store.read(path(digest));
  const reader = body.getReader();
  const bytes = new Uint8Array(Math.min(maxBytes, metadata.size));
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) throw loadError(422, "EXTENSION_ARCHIVE_DIGEST_MISMATCH");
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== metadata.size || new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== digest)
    throw loadError(422, "EXTENSION_ARCHIVE_DIGEST_MISMATCH");
  return bytes;
}

/** Reject oversized or replaced objects before any module is evaluated. */
export async function readArchive(store: ObjectStore | null, digest: string) {
  return inspectArchive(await readArchiveBytes(store, digest));
}

/** A confirmation names the exact bytes previously inspected by the administrator. */
export async function saveArchive(store: ObjectStore | null, bytes: Uint8Array, digest: string) {
  if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
  if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== digest) throw new ExtensionError(422, "确认摘要不匹配", "EXTENSION_CONFIRMATION_MISMATCH");
  await store.put(path(digest), bytes, { size: bytes.length, contentType: "application/zip" });
  // The exact bytes passed inspectArchive() before confirmation; verify stored bytes without repeating image decoding under selectionLock.
  await readArchiveBytes(store, digest);
}

/** Only a confirmed missing or corrupt ZIP may be replaced. Leave existing archives alone on storage outages. */
export async function verifyOrRepairArchive(store: ObjectStore | null, bytes: Uint8Array, digest: string) {
  try {
    await readArchiveBytes(store, digest);
  } catch (error) {
    if (
      (error instanceof ObjectStoreError && error.code === "missing") ||
      (error instanceof ExtensionError && error.status === 422)
    ) {
      await saveArchive(store, bytes, digest).catch(() => {
        throw new ExtensionError(503, "恢复扩展包失败，请检查对象存储", "EXTENSION_ARCHIVE_REPAIR_FAILED");
      });
      return;
    }
    throw new ExtensionError(503, "验证已有扩展包失败，请检查对象存储", "EXTENSION_ARCHIVE_VERIFICATION_FAILED");
  }
}

/** ObjectStore deletion is idempotent, including a retry after an interrupted cleanup. */
export async function removeArchive(store: ObjectStore | null, digest: string) {
  if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
  await store.delete(path(digest));
}
