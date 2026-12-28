import { parse, type AnyNode } from "acorn";
import { simple } from "acorn-walk";
import { strToU8, zipSync } from "fflate";
import { validateManifest, type Manifest } from "./manifest";
import { compileDeclaration, parseContracts, type Contracts, type Extension } from "./declaration";
import { ContractError } from "./schema";
import { readStoredZip } from "./stored-zip";

/** Maximum size of the complete console extension ZIP, including headers. */
export const maxBytes = 64 * 1024 * 1024;
const sizeError = `扩展包超过 ${maxBytes / 1024 / 1024} MiB`;

/** 不执行入口。Bun 的导入清单不包含所有动态表达式和 require，按语法树检查这些引用。 */
function checkEntry(entry: "server.mjs" | "web.mjs", code: string) {
  function external(): never {
    throw new ContractError(entry, "入口必须为独立模块", "SDK_ENTRY_IMPORT", { entry });
  }
  const required = entry === "server.mjs" ? "activate" : "register";
  try {
    const module = parse(code, { sourceType: "module", ecmaVersion: "latest" });
    function checkRequire(object: AnyNode, property: AnyNode) {
      if (object.type !== "MetaProperty" && !(object.type === "Identifier" && object.name === "module")) return;
      if ((property.type === "Identifier" && property.name === "require") || (property.type === "Literal" && property.value === "require")) external();
    }
    function destructure(pattern: AnyNode, source?: AnyNode | null) {
      if (pattern.type !== "ObjectPattern" || !source) return;
      for (const prop of pattern.properties)
        if (prop.type === "Property") checkRequire(source, prop.key);
    }
    simple(module, {
      ImportDeclaration: external,
      ImportExpression: external,
      ExportAllDeclaration: external,
      ExportNamedDeclaration(node) { if (node.source) external(); },
      Identifier(node) { if (node.name === "require") external(); },
      MemberExpression({ object, property }) { checkRequire(object, property); },
      VariableDeclarator({ id, init }) { destructure(id, init); },
      AssignmentExpression({ left, right }) { destructure(left, right); },
      AssignmentPattern({ left, right }) { destructure(left, right); },
    });
    if (!new Bun.Transpiler({ loader: "js" }).scan(code).exports.includes(required))
      throw new ContractError(entry, "缺少导出 " + required, "SDK_ENTRY_EXPORT", { entry });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError(entry, "Invalid ESM entry", "SDK_ENTRY_INVALID", { entry });
  }
}

/** 方法约束在清单合法后检查，保留清单错误的诊断优先级。 */
function checkGetInputs(manifest: Manifest, contracts: Contracts) {
  for (const op of manifest.operations) {
    if (op.method !== "GET") continue;
    const { input } = contracts.operations[op.key]!;
    if (Object.keys(input.properties).length)
      throw new ContractError(op.contract, "GET 不接受输入", "SDK_GET_INPUT");
  }
}

/** Build deterministic stored ZIPs, with no dependency installation or extraction step. */
export function pack(input: Extension, server?: string, web?: string) {
  const source = compileDeclaration(input, server, web);
  const manifest = validateManifest(source.manifest, server, web);
  const { contracts } = source;
  checkGetInputs(manifest, contracts);
  const files: Record<string, Uint8Array> = {
    "manifest.json": strToU8(JSON.stringify(manifest)),
    "contracts.json": strToU8(JSON.stringify(contracts)),
  };
  for (const [name, code] of [["server.mjs", server], ["web.mjs", web]] as const) {
    if (!code) continue;
    checkEntry(name, code);
    files[name] = strToU8(code);
  }
  const bytes = zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });
  if (bytes.length > maxBytes) throw new ContractError("extension.zip", sizeError, "SDK_ARCHIVE_LIMIT");
  return bytes;
}

/** Validate the uploaded content independently of the builder's ZIP timestamps and entry order. */
export function unpack(bytes: Uint8Array) {
  if (bytes.length > maxBytes) throw new ContractError("extension.zip", sizeError, "SDK_ARCHIVE_LIMIT");
  const files = readStoredZip(bytes);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  function decode(name: string) {
    const content = files.get(name);
    if (!content) throw new ContractError(name, "缺少文件");
    try { return decoder.decode(content); }
    catch { throw new ContractError(name, "Invalid UTF-8", "SDK_ARCHIVE_ENTRY"); }
  }
  function json(name: string) {
    const text = decode(name);
    try { return JSON.parse(text); }
    catch { throw new ContractError(name, "无效 JSON"); }
  }
  const raw = json("manifest.json");
  function entry(key: "server" | "web") {
    const name = `${key}.mjs` as const;
    if (raw?.entry?.[key] && !files.has(name)) throw new ContractError(name, "缺少入口", "SDK_ENTRY_MISMATCH");
    if (!files.has(name)) return;
    const code = decode(name);
    checkEntry(name, code);
    return code;
  }
  const server = entry("server"), web = entry("web");
  const manifest = validateManifest(raw, server, web);
  const contracts = parseContracts(manifest, json("contracts.json"));
  checkGetInputs(manifest, contracts);
  return { manifest, contracts, server, web };
}
