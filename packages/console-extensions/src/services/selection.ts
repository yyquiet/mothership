import { isDeepStrictEqual } from "node:util";
import { SdkError, validateGroupSet, type Manifest } from "@mothership/console-sdk";
import type { ResourceProtocol } from "@mothership/extension-resources";
import type { Candidate } from "../../contracts";
import { loadError } from "../errors";
import { ExtensionError } from "../types";

/** Validate the prospective set, replacing the previous selection of the same package. */
export function validateSelection(candidate: Candidate, history: Candidate[], selected: Manifest[]) {
  const { manifest, digest } = candidate;
  if (history.some((entry) => entry.manifest.version === manifest.version && entry.digest !== digest))
    throw new ExtensionError(409, "同版本内容不同，请更新版本号", "EXTENSION_VERSION_CONFLICT");
  // Reinstalling preserves the installation's data and grants. A theme identity must never acquire executable entries.
  if (history.some(entry => !!entry.manifest.theme !== !!manifest.theme))
    throw loadError(409, "EXTENSION_CONTRACT_INVALID", { location: "contributes.theme" });
  if (manifest.appearance && selected.some((m) => m.appearance))
    throw new ExtensionError(409, "请先停用其他品牌扩展，再启用此包", "EXTENSION_BRAND_CONFLICT");
  try {
    validateGroupSet([...selected, manifest]);
  } catch (error) {
    if (error instanceof SdkError) throw loadError(409, "EXTENSION_GROUP_CONFLICT", error.params);
    throw loadError(409, "EXTENSION_GROUP_CONFLICT");
  }
}

/** 不改变文件范围时无需为普通换包加载所有保留定义。 */
export function changesStorage(manifest: Manifest, prior: Pick<ResourceProtocol, "key" | "storage">) {
  const next = manifest.resources.find(resource => resource.key === prior.key);
  return !!next && !isDeepStrictEqual(next.storage, prior.storage);
}

/** 升级和回退不能更改同键的文件授权范围；重装还需完整支持保留的资源协议。 */
export function validateRetainedResources(manifest: Manifest, retained: readonly ResourceProtocol[], reinstall: boolean) {
  for (const prior of retained) {
    const next = manifest.resources.find(resource => resource.key === prior.key);
    if (!reinstall && !next) continue;
    if (next && isDeepStrictEqual(next.storage, prior.storage)) {
      if (!reinstall || (next.protocol === prior.protocol && next.tool === prior.tool &&
        isDeepStrictEqual(next.fields, prior.fields) && isDeepStrictEqual(next.inputs, prior.inputs))) continue;
    }
    throw new ExtensionError(409, "Incompatible retained resource protocol.", "EXTENSION_RETAINED_PROTOCOL_INCOMPATIBLE");
  }
}
