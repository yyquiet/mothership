import { SdkError } from "./errors";
import { strToU8, zipSync, unzipSync } from "fflate";
import { validateManifest, type Manifest } from "./manifest";

/** Maximum size of the complete console extension ZIP, including headers. */
export const maxBytes = 64 * 1024 * 1024;
const sizeError = `扩展包超过 ${maxBytes / 1024 / 1024} MiB`;

/** Build deterministic stored ZIPs, with no dependency installation or extraction step. */
export function pack(input: unknown, server?: string, web?: string) {
  return encode(validateManifest(input, server, web), server, web);
}

function encode(m: Manifest, server?: string, web?: string) {
  const files: Record<string, Uint8Array> = { "manifest.json": strToU8(JSON.stringify(m)) };
  for (const [name, code] of [
    ["server.mjs", server],
    ["web.mjs", web],
  ] as const) {
    if (!code) continue;
    const result = new Bun.Transpiler({ loader: "js" }).scan(code);
    if (result.imports.length || /\brequire\s*\(/.test(code)) throw new SdkError("SDK_ENTRY_IMPORT", "入口必须为独立模块 " + name);
    const entry = name === "server.mjs" ? "activate" : "register";
    if (!result.exports.includes(entry)) throw new SdkError("SDK_ENTRY_EXPORT", name + " 缺少导出 " + entry);
    files[name] = strToU8(code);
  }
  const bytes = zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });
  if (bytes.length > maxBytes) throw new SdkError("SDK_ARCHIVE_LIMIT", sizeError);
  return bytes;
}

/** Require byte-for-byte canonical layout including local headers, CRCs, attributes and paths. */
export function unpack(bytes: Uint8Array) {
  if (bytes.length > maxBytes) throw new SdkError("SDK_ARCHIVE_LIMIT", sizeError);
  let size = 0;
  const seen = new Set<string>();
  const files = unzipSync(bytes, {
    filter(entry) {
      size += entry.size;
      if (
        entry.compression ||
        size > maxBytes ||
        seen.has(entry.name) ||
        !["manifest.json", "server.mjs", "web.mjs"].includes(entry.name)
      )
        throw new SdkError("SDK_ARCHIVE_ENTRY", "无效 ZIP 条目");
      seen.add(entry.name);
      return true;
    },
  });
  const decode = (name: string) => files[name] && new TextDecoder("utf-8", { fatal: true }).decode(files[name]);
  const server = decode("server.mjs"),
    web = decode("web.mjs");
  const manifest = validateManifest(JSON.parse(decode("manifest.json")), server, web);
  if (!Buffer.from(bytes).equals(encode(manifest, server, web))) throw new SdkError("SDK_ARCHIVE_FORMAT", "请使用 SDK 重新打包");
  return { manifest, server, web };
}
