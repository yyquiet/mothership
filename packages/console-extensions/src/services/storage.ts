import type { ExtensionStorage } from "@mothership/console-sdk/server";
import type { Manifest } from "@mothership/console-sdk";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import { loadError } from "../errors";
import { restoreLegacyPaths, type fileIndex } from "../repositories/files";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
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

const blobKey = (id: string, objectId: string) => `console-extension-blobs/${id}/${objectId}`;
const storageRoot = (id: string, space: string) => space === "default" ? `console-extension-data/${id}/` : `console-extension-spaces/${id}/${space}/`;

/** 离线回退到只认识旧对象键的控制层。只操作当前安装的文件前缀，不触碰制品或源对象。 */
export function restoreExtensionFiles(db: PostgresJsDatabase, store: ObjectStore) {
  async function read(key: string) {
    const { body, metadata } = await store.read(key);
    if (metadata.size > maxFileBytes) {
      await body.cancel();
      throw tooLarge();
    }
    return { bytes: await new Response(body).bytes(), metadata };
  }
  return restoreLegacyPaths(db, async ({ installationId, path, objectId }) => {
    const space = path.startsWith("console-extension-spaces/") ? path.split("/", 3)[2] : "default";
    if (!space || !/^[a-z][a-z0-9-]{0,63}$/.test(space)) throw invalid();
    const prefix = storageRoot(installationId, space);
    if (!path.startsWith(prefix) || Buffer.byteLength(path) > 1024) throw invalid();
    relativePath(path.slice(prefix.length));
    if (objectId === null) {
      await store.delete(path);
      if (await store.head(path)) throw Error("Legacy deletion not confirmed");
      return;
    }
    const { bytes, metadata } = await read(blobKey(installationId, objectId));
    await store.put(path, bytes, { size: bytes.length, contentType: metadata.contentType });
    if (Buffer.compare(bytes, (await read(path)).bytes) !== 0) throw Error("Legacy copy mismatch");
  });
}

/** 扩展无法指定桶、安装 ID 或版本。所有操作共用本次调用的取消信号。 */
export function storageFor(store: ObjectStore | null, files: ReturnType<typeof fileIndex>, row: Row,
  signal: AbortSignal, writable: boolean, manifest: Manifest, space?: string) {
  if (!space) return;
  const declaration = manifest.capabilities?.storage?.[space];
  if (!declaration) throw new ExtensionError(403, "未声明文件空间", "EXTENSION_FILE_ACCESS_DENIED");
  if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
  const { id } = row;
  const blob = (objectId: string) => blobKey(id, objectId);
  // 未收录的路径仍从原位置读取。此后只写一次性对象键，即使 S3 在请求报错后才落盘也不可见。
  async function resolve(path: string) {
    const ref = await files.lookup(id, path);
    return ref === undefined ? path : ref === null ? null : blob(ref);
  }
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
    if (previous !== null) await store.delete(previous === undefined ? path : blob(previous), signal)
      .catch(() => console.warn("扩展旧文件待回收", id));
  };
  return extensionStorage({
    async put(path, body, options) {
      const objectId = crypto.randomUUID();
      const result = await store.put(blob(objectId), body, options);
      await publish(path, objectId);
      return result;
    },
    async read(path) {
      const result = await readCurrent(path, name => store.read(name, signal));
      if (!result) throw new ObjectStoreError("missing", "文件不存在");
      return result;
    },
    head: path => readCurrent(path, name => store.head(name, signal)),
    async *list(prefix) {
      const paths = new Set<string>();
      for await (const path of store.list(prefix, signal)) paths.add(path);
      const entries = await files.list(id, prefix);
      signal.throwIfAborted();
      for (const { path, objectId } of entries) {
        if (objectId) paths.add(path);
        else paths.delete(path);
      }
      yield* paths;
    },
    delete: path => publish(path, null),
  }, id, signal, writable, space, declaration.permissions);
}

export function extensionStorage(store: Omit<ObjectStore, "close">, id: string, signal: AbortSignal, writable: boolean,
  space = "default", permissions: ("read" | "write" | "delete")[] = ["read", "write", "delete"]): ExtensionStorage {
  // 默认空间保留存量路径；命名空间单独分区，默认空间的遍历不能读到它们。
  const root = storageRoot(id, space);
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
      const name = key(path, "write");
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
      check("read");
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
      await store.delete(key(path, "delete"), signal);
    },
  };
}
