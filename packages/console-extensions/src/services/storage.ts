import type { ExtensionStorage } from "@mothership/console-sdk/server";
import type { Manifest } from "@mothership/console-sdk";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { loadError } from "../errors";
import type { fileIndex } from "../repositories/files";
import type { Row } from "../repositories/installations";
import { ExtensionError } from "../types";

const maxFileBytes = 16 * 1024 * 1024;
const tooLarge = () => new ExtensionError(413, `单个扩展文件不能超过 ${maxFileBytes / 1024 / 1024} MiB`, "EXTENSION_FILE_SIZE_LIMIT", { maxBytes: maxFileBytes });
const invalid = () => new ExtensionError(422, "扩展文件路径无效", "EXTENSION_FILE_PATH_INVALID");

/** 只接受原始相对路径，不做 URL 解码或路径归一化，避免不同输入指向同一对象。 */
function relativePath(path: string) {
  if (typeof path !== "string" || !path || path.length > 1024 || /[\\%:\p{Cc}\p{Cs}]/u.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) throw invalid();
  return path;
}

/** 扩展无法指定桶、安装 ID 或版本。所有操作共用本次调用的取消信号。 */
export function storageFor(store: ObjectStore | null, files: ReturnType<typeof fileIndex>, row: Pick<Row, "id" | "generation">,
  signal: AbortSignal, writable: boolean, manifest: Pick<Manifest, "capabilities">, space?: string): ExtensionStorage | undefined {
  if (!space) return;
  const declaration = manifest.capabilities?.storage?.[space];
  if (!declaration) throw new ExtensionError(403, "未声明文件空间", "EXTENSION_FILE_ACCESS_DENIED");
  if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
  const { id } = row;
  const blob = (objectId: string) => `console-extension-blobs/${id}/${objectId}`;
  // 稳定版只有默认空间使用原路径。命名空间只读已提交的文件索引。
  const useLegacyPaths = space === "default";
  const root = useLegacyPaths ? `console-extension-data/${id}/` : `console-extension-spaces/${id}/${space}/`;
  const { permissions } = declaration;
  function objectKey(path: string, ref: string | null | undefined) {
    if (ref === undefined && useLegacyPaths) return path;
    return ref ? blob(ref) : null;
  }
  const resolve = async (path: string) => objectKey(path, await files.lookup(id, path));
  // GET/HEAD 与发布不共用事务。只有旧对象已回收且指针确实前移时才重读，不重试真实缺失或传输错误。
  async function readCurrent<T>(path: string, fetch: (name: string) => Promise<T | null>): Promise<T | null> {
    let name = await resolve(path);
    while (name !== null) {
      signal.throwIfAborted();
      try {
        const result = await fetch(name);
        if (result !== null) return result;
      } catch (error) {
        if (!(error instanceof ObjectStoreError && error.code === "missing")) throw error;
      }
      signal.throwIfAborted();
      const next = await resolve(path);
      if (next === name) return null;
      name = next;
    }
    return null;
  }
  const publish = async (path: string, objectId: string | null) => {
    const previous = await files.replace(row, path, objectId, signal);
    // 只在提交得到确认后回收旧对象。提交回执丢失时不能误删可能刚生效的新内容。
    const old = objectKey(path, previous);
    if (old) await store.delete(old, signal).catch(() => console.warn("扩展旧文件待回收", id));
  };

  function check(action: "read" | "write" | "delete") {
    signal.throwIfAborted();
    if (action !== "read" && !writable) throw new ExtensionError(403, "GET 操作不能修改扩展文件", "EXTENSION_FILE_READ_ONLY");
    if (!permissions.includes(action)) throw new ExtensionError(403, "无文件操作权限", "EXTENSION_FILE_ACCESS_DENIED");
  }
  function key(path: string, action: "read" | "write" | "delete" = "read") {
    check(action);
    const value = root + relativePath(path);
    if (Buffer.byteLength(value) > 1024) throw invalid();
    return value;
  }

  const readBytes = async (path: string) => {
    const result = await readCurrent(key(path), name => store.read(name, signal));
    if (!result) return null;
    if (result.metadata.size > maxFileBytes) {
      await result.body.cancel();
      throw tooLarge();
    }
    // ObjectStore 在流读取时校验实际字节数与元数据一致。
    return new Response(result.body).bytes();
  };

  return {
    readBytes,
    async read(path) {
      const bytes = await readBytes(path);
      if (!bytes) return null;
      try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw new ExtensionError(422, "文件不是 UTF-8 文本，请使用 readBytes", "EXTENSION_FILE_ENCODING_INVALID"); }
    },
    async write(path, data) {
      const name = key(path, "write");
      const text = typeof data === "string";
      if (!text && !(data instanceof Uint8Array)) throw new ExtensionError(422, "文件内容应为字符串或字节数组", "EXTENSION_FILE_CONTENT_INVALID");
      const size = text ? Buffer.byteLength(data) : data.byteLength;
      if (size > maxFileBytes) throw tooLarge();
      const contentType = text ? "text/plain; charset=utf-8" : "application/octet-stream";
      const objectId = crypto.randomUUID();
      await store.put(blob(objectId), text ? Buffer.from(data) : data, { size, contentType, signal });
      await publish(name, objectId);
    },
    async exists(path) {
      return await readCurrent(key(path), name => store.head(name, signal)) !== null;
    },
    async list(directory = "") {
      check("read");
      if (typeof directory !== "string") throw invalid();
      const prefix = directory === "" ? root : key(directory.replace(/\/$/, "")) + "/";
      const paths = new Set<string>();
      if (useLegacyPaths) {
        for await (const name of store.list(prefix, signal)) paths.add(name);
      }
      const entries = await files.list(id, prefix);
      signal.throwIfAborted();
      for (const { path, objectId } of entries) {
        if (objectId) paths.add(path);
        else paths.delete(path);
      }
      return Array.from(paths, name => {
        if (!name.startsWith(prefix)) throw new ExtensionError(503, "文件列表范围无效", "EXTENSION_FILE_LIST_INVALID");
        return relativePath(name.slice(root.length));
      });
    },
    async delete(path) {
      await publish(key(path, "delete"), null);
    },
  };
}
