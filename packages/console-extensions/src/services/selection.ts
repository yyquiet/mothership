import { isDeepStrictEqual } from "node:util";
import { validateGroupSet, type Manifest } from "@mothership/console-sdk";
import type { ResourceProtocol } from "@mothership/extension-resources";
import type { Candidate } from "../../contracts";
import { loadError, safePackageMessage } from "../errors";
import { ExtensionError } from "../types";

/** Validate the prospective set, replacing the previous selection of the same package. */
export function validateSelection(candidate: Candidate, history: Candidate[], selected: Manifest[]) {
  const { manifest, digest } = candidate;
  // 宿主尚无服务绑定。如果到启动时才失败，已确认的目标会替换可用版本。
  if (Object.keys(manifest.services?.provides ?? {}).length || Object.keys(manifest.services?.consumes ?? {}).length)
    throw new ExtensionError(422, "当前宿主尚不支持服务绑定", "EXTENSION_CONTRACT_INVALID", { location: "services" });
  if (history.some((entry) => entry.manifest.version === manifest.version && entry.digest !== digest))
    throw new ExtensionError(409, "同版本内容不同，请更新版本号", "EXTENSION_VERSION_CONFLICT");
  if (manifest.appearance && selected.some((m) => m.appearance))
    throw new ExtensionError(409, "请先停用其他品牌扩展，再启用此包", "EXTENSION_BRAND_CONFLICT");
  try {
    validateGroupSet([...selected, manifest]);
  } catch (error) {
    // Both manifests are visible to the reviewer. Preserve SDK diagnostics with safe identifiers only.
    if (error instanceof Error && (safePackageMessage(error.message) ||
      /^导航分组 [a-z][a-z0-9-]{0,63} 的 (?:title|order|icon) 冲突（[a-z][a-z0-9-]{0,63} = [\p{L}\d _-]{1,120}，[a-z][a-z0-9-]{0,63} = [\p{L}\d _-]{1,120}）$/u.test(error.message)))
      throw new ExtensionError(409, error.message, "EXTENSION_GROUP_CONFLICT");
    throw loadError(409, "EXTENSION_GROUP_CONFLICT");
  }
}

/** Match retained data without loading or executing either the old or the new package. */
export function validateReinstall(manifest: Manifest, retained: readonly ResourceProtocol[]) {
  for (const prior of retained) {
    const next = manifest.resources.find((resource) => resource.key === prior.key);
    if (
      !next ||
      next.protocol !== prior.protocol ||
      next.tool !== prior.tool ||
      !isDeepStrictEqual(next.fields, prior.fields) ||
      !isDeepStrictEqual(next.inputs, prior.inputs)
    )
      throw new ExtensionError(409, "保留资源的类型或工具协议不兼容：" + prior.key, "EXTENSION_RETAINED_PROTOCOL_INCOMPATIBLE");
  }
}
