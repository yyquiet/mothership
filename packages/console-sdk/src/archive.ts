import { strToU8, zipSync, unzipSync } from "fflate";
import { validateManifest, type Manifest } from "./manifest";
import { compileDeclaration, parseContracts, type Contracts, type Extension } from "./declaration";
import { ContractError } from "./schema";

/** Maximum size of the complete console extension ZIP, including headers. */
export const maxBytes = 64 * 1024 * 1024;
const sizeError = `扩展包超过 ${maxBytes / 1024 / 1024} MiB`;

/** Build deterministic stored ZIPs, with no dependency installation or extraction step. */
export function pack(input: Extension, server?: string, web?: string) {
  const source = compileDeclaration(input, server, web);
  const manifest = validateManifest(source.manifest, server, web);
  return encode(manifest, parseContracts(manifest, source.contracts), server, web);
}

function encode(m: Manifest, contracts: Contracts, server?: string, web?: string) {
  const files: Record<string, Uint8Array> = {
    "manifest.json": strToU8(JSON.stringify(m)),
    "contracts.json": strToU8(JSON.stringify(contracts)),
  };
  for (const [name, code] of [
    ["server.mjs", server],
    ["web.mjs", web],
  ] as const) {
    if (!code) continue;
    const result = new Bun.Transpiler({ loader: "js" }).scan(code);
    if (result.imports.length || /\brequire\s*\(/.test(code)) throw new ContractError(name, "入口必须为独立模块", "SDK_ENTRY_IMPORT", { entry: name });
    const entry = name === "server.mjs" ? "activate" : "register";
    if (!result.exports.includes(entry)) throw new ContractError(name, "缺少导出 " + entry, "SDK_ENTRY_EXPORT");
    files[name] = strToU8(code);
  }
  const bytes = zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });
  if (bytes.length > maxBytes) throw new ContractError("extension.zip", sizeError, "SDK_ARCHIVE_LIMIT");
  return bytes;
}

/** Require byte-for-byte canonical layout including local headers, CRCs, attributes and paths. */
export function unpack(bytes: Uint8Array) {
  if (bytes.length > maxBytes) throw new ContractError("extension.zip", sizeError, "SDK_ARCHIVE_LIMIT");
  let size = 0;
  const seen = new Set<string>();
  const files = unzipSync(bytes, {
    filter(entry) {
      size += entry.size;
      if (
        entry.compression ||
        size > maxBytes ||
        seen.has(entry.name) ||
        !["manifest.json", "contracts.json", "server.mjs", "web.mjs"].includes(entry.name)
      )
        throw new ContractError("extension.zip", "无效 ZIP 条目", "SDK_ARCHIVE_ENTRY");
      seen.add(entry.name);
      return true;
    },
  });
  const decode = (name: string) => files[name] && new TextDecoder("utf-8", { fatal: true }).decode(files[name]);
  const server = decode("server.mjs"),
    web = decode("web.mjs");
  function json(name: string) {
    if (!seen.has(name)) throw new ContractError(name, "缺少文件");
    try { return JSON.parse(decode(name)); }
    catch { throw new ContractError(name, "无效 JSON"); }
  }
  const raw = json("manifest.json");
  if (raw?.format !== 2) throw new ContractError("manifest.json.format", "扩展包格式不受支持，请重新构建", "SDK_ARCHIVE_FORMAT");
  for (const name of ["server", "web"]) {
    if (raw.entry?.[name] && !seen.has(name + ".mjs")) throw new ContractError(name + ".mjs", "缺少入口", "SDK_ENTRY_MISMATCH");
  }
  const manifest = validateManifest(raw, server, web);
  const contracts = parseContracts(manifest, json("contracts.json"));
  if (!Buffer.from(bytes).equals(encode(manifest, contracts, server, web))) throw new ContractError("extension.zip", "请从源码重新构建", "SDK_ARCHIVE_FORMAT");
  return { manifest, contracts, server, web };
}
