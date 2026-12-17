import type { ExtensionStorage } from "@mothership/console-sdk/server";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { loadError } from "../errors";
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
export function extensionStorage(store: ObjectStore | null, id: string, signal: AbortSignal, writable: boolean): ExtensionStorage {
  if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
  const root = `console-extension-data/${id}/`;
  function key(path: string, write = false) {
    signal.throwIfAborted();
    if (write && !writable) throw new ExtensionError(403, "GET 操作不能修改扩展文件", "EXTENSION_FILE_READ_ONLY");
    const value = root + relativePath(path);
    if (Buffer.byteLength(value) > 1024) throw invalid();
    return value;
  }

  const readBytes = async (path: string) => {
    const name = key(path);
    try {
      const { body, metadata } = await store.read(name, signal);
      if (metadata.size > maxFileBytes) {
        await body.cancel();
        throw tooLarge();
      }
      // ObjectStore 在流读取时校验实际字节数与元数据一致。
      return await new Response(body).bytes();
    } catch (error) {
      if (error instanceof ObjectStoreError && error.code === "missing") return null;
      throw error;
    }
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
      const name = key(path, true);
      const text = typeof data === "string";
      if (!text && !(data instanceof Uint8Array)) throw new ExtensionError(422, "文件内容应为字符串或字节数组", "EXTENSION_FILE_CONTENT_INVALID");
      const size = text ? Buffer.byteLength(data) : data.byteLength;
      if (size > maxFileBytes) throw tooLarge();
      const contentType = text ? "text/plain; charset=utf-8" : "application/octet-stream";
      await store.put(name, text ? Buffer.from(data) : data, { size, contentType, signal });
    },
    async exists(path) {
      return await store.head(key(path), signal) !== null;
    },
    async list(directory = "") {
      signal.throwIfAborted();
      if (typeof directory !== "string") throw invalid();
      const prefix = directory === "" ? root : key(directory.replace(/\/$/, "")) + "/";
      const paths: string[] = [];
      for await (const name of store.list(prefix, signal)) {
        if (!name.startsWith(prefix)) throw new ExtensionError(503, "文件列表范围无效", "EXTENSION_FILE_LIST_INVALID");
        paths.push(relativePath(name.slice(root.length)));
      }
      return paths;
    },
    async delete(path) {
      await store.delete(key(path, true), signal);
    },
  };
}
