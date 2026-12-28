import type { ExtensionStorage, FileTicket } from "@mothership/console-sdk/server";
import type { Manifest } from "@mothership/console-sdk";
import { ObjectStoreError, type ObjectStore } from "@mothership/oss";
import type { GenerationScope } from "./lifecycle/scope";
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

const transferLimit = 256 * 1024 * 1024;
type Files = ReturnType<typeof fileIndex>;
type Installation = Pick<Row, "id" | "generation">;
export type Transfer = { path: string; size: number } & (
  | { method: "PUT"; expectedVersion: string | null }
  | { method: "GET"; object: string }
);
export type IssueTicket = (transfer: Transfer) => FileTicket;
const blob = (id: string, objectId: string) => `console-extension-blobs/${id}/${objectId}`;
function objectKey(id: string, ref: string | null | undefined) {
  return ref ? blob(id, ref) : null;
}

// 发布回执丢失时必须先在安装锁内核对索引。无法核实时保留对象，不能误删已提交的内容。
async function reclaim(store: ObjectStore, files: Files, id: string, path: string, objectId: string, uncertain = false) {
  const remove = async () => {
    if (uncertain && await files.referenced(id, path, objectId)) return;
    await store.delete(blob(id, objectId), AbortSignal.timeout(2000));
  };
  try { await remove(); } catch {
    console.warn("扩展文件待回收", id);
    return remove;
  }
}

async function publish(store: ObjectStore, files: Files, row: Installation, signal: AbortSignal, path: string,
  objectId: string | null) {
  let previous;
  try {
    previous = await files.replace(row, path, objectId, signal);
  } catch (error) {
    if (objectId) await reclaim(store, files, row.id, path, objectId, true);
    throw error;
  }
  if (previous) await reclaim(store, files, row.id, path, previous);
}

export const invalidTicket = () => new ExtensionError(403, "文件凭证不可用", "EXTENSION_FILE_TICKET_INVALID");
const incomplete = () => new ExtensionError(422, "上传长度不匹配", "EXTENSION_FILE_LENGTH_INVALID");

/** 不预读。未消费的 Response 也必须在断连或停用时主动取消底层流。 */
function downloadBody(body: ReadableStream<Uint8Array>, signal: AbortSignal, finish: () => void) {
  const reader = body.getReader();
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let stopping: Promise<void> | undefined;
  function stop(reason?: unknown) {
    signal.removeEventListener("abort", abort);
    return stopping ??= reader.cancel(reason).catch(() => {}).finally(finish);
  }
  function abort() {
    controller.error(signal.reason);
    void stop(signal.reason);
  }
  return new ReadableStream<Uint8Array>({
    start(output) {
      controller = output;
      signal.addEventListener("abort", abort, { once: true });
    },
    async pull() {
      try {
        const chunk = await reader.read();
        if (stopping) return;
        if (!chunk.done) return controller.enqueue(chunk.value);
        controller.close();
      } catch (error) {
        controller.error(error);
      }
      if (!stopping) {
        signal.removeEventListener("abort", abort);
        finish();
      }
    },
    cancel: stop,
  }, { highWaterMark: 0 });
}

/** 只接收宿主票据里的完整索引键。对象存储流核对实际字节数，发布前再次复核当前身份。 */
export async function transferFile(store: ObjectStore, files: Files, row: Installation, transfer: Transfer,
  request: Request, scope: GenerationScope, trackStream: (signal: AbortSignal) => void, authorize: () => Promise<void>) {
  const { size, path } = transfer;
  if (scope.signal.aborted) throw invalidTicket();
  const signal = AbortSignal.any([request.signal, scope.signal]);
  const completed = new AbortController();
  const done = Promise.withResolvers<void>();
  let retry: (() => Promise<void>) | undefined;
  const detach = scope.own("storage", async () => {
    await done.promise;
    await retry?.();
  });
  function finish() {
    if (!retry) detach();
    completed.abort();
    done.resolve();
  }
  let streaming = false;
  try {
    signal.throwIfAborted();
    if (transfer.method === "PUT") {
      const length = request.headers.get("content-length");
      if (!request.body || (length !== null && length !== String(size))) throw incomplete();
      const objectId = crypto.randomUUID();
      const name = blob(row.id, objectId);
      let publishing = false;
      try {
        await store.put(name, request.body, { size, contentType: "application/octet-stream", signal });
        await authorize();
        signal.throwIfAborted();
        publishing = true;
        const previous = await files.replace(row, path, objectId, signal, transfer.expectedVersion);
        if (previous) retry = await reclaim(store, files, row.id, path, previous);
      } catch (error) {
        const rejected = error instanceof ExtensionError &&
          (error.code === "EXTENSION_FILE_VERSION_CONFLICT" || error.code === "EXTENSION_DISABLED");
        retry = await reclaim(store, files, row.id, path, objectId, publishing && !rejected);
        throw error;
      }
      return { size };
    }
    trackStream(completed.signal);
    // 不走 readCurrent 的覆盖重试，旧凭证绝不能跟随同名文件的指针。
    if (objectKey(row.id, await files.lookup(row.id, path)) !== transfer.object) throw invalidTicket();
    const { body, metadata, released } = await store.read(transfer.object, signal);
    try {
      if (metadata.size !== size) throw invalidTicket();
      await authorize();
      if (objectKey(row.id, await files.lookup(row.id, path)) !== transfer.object) throw invalidTicket();
      signal.throwIfAborted();
      // S3 适配器直接报告底层传输释放。其他存储通过消费端的结束或取消收尾。
      const response = new Response(released ? body : downloadBody(body, signal, finish), { headers: {
        "Content-Type": "application/octet-stream", "Content-Length": String(size), "Content-Disposition": "attachment",
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Accept-Ranges": "none",
      } });
      if (released) void released.then(finish, finish);
      streaming = true;
      return response;
    } catch (error) {
      await body.cancel().catch(() => {});
      await released;
      throw error;
    }
  } catch (error) {
    if (scope.signal.aborted) throw invalidTicket();
    if (!(error instanceof ObjectStoreError)) throw error;
    if (error.code === "missing") throw invalidTicket();
    if (error.code === "invalid" && transfer.method === "PUT") throw incomplete();
    throw new ExtensionError(503, "文件传输失败", "EXTENSION_FILE_TRANSFER_FAILED");
  } finally {
    if (!streaming) finish();
  }
}

/** 扩展无法指定桶、安装 ID 或版本。所有操作共用本次调用的取消信号。 */
export function storageFor(store: ObjectStore | null, files: Files, row: Installation,
  signal: AbortSignal, writable: boolean, manifest: Pick<Manifest, "capabilities">, binding?: Manifest["operations"][number]["storage"], issue?: IssueTicket): ExtensionStorage | undefined {
  if (!binding || (!store && binding.optional)) return;
  const space = binding.space;
  const declaration = manifest.capabilities?.storage?.[space];
  if (!declaration) throw new ExtensionError(403, "未声明文件空间", "EXTENSION_FILE_ACCESS_DENIED");
  if (!store) throw loadError(503, "EXTENSION_STORAGE_UNCONFIGURED");
  const { id } = row;
  // 保留已提交的索引键前缀，两个空间都只通过索引定位对象。
  const root = space === "default" ? `console-extension-data/${id}/` : `console-extension-spaces/${id}/${space}/`;
  const { permissions } = declaration;
  const resolve = async (path: string) => objectKey(id, await files.lookup(id, path));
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
    ...(issue && {
      async createDownloadTicket(path: string) {
        const index = key(path);
        const ref = await readCurrent(index, async object => {
          const head = await store.head(object, signal);
          return head && { object, size: head.size };
        });
        signal.throwIfAborted();
        if (!ref) throw invalidTicket();
        return issue({ method: "GET", path: index, ...ref });
      },
      async createUploadTicket(path: string, size: number) {
        const index = key(path, "write");
        if (!Number.isSafeInteger(size) || size <= 0) throw incomplete();
        if (size > transferLimit) throw new ExtensionError(413, "上传文件过大", "EXTENSION_FILE_SIZE_LIMIT", { maxBytes: transferLimit });
        const expectedVersion = await files.version(id, index);
        signal.throwIfAborted();
        return issue({ method: "PUT", path: index, size, expectedVersion });
      },
    }),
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
      await store.put(blob(id, objectId), text ? Buffer.from(data) : data, { size, contentType, signal });
      await publish(store, files, row, signal, name, objectId);
    },
    async stat(path) {
      const head = await readCurrent(key(path), name => store.head(name, signal));
      return head && { size: head.size };
    },
    async list(directory = "") {
      check("read");
      if (typeof directory !== "string") throw invalid();
      const prefix = directory === "" ? root : key(directory.replace(/\/$/, "")) + "/";
      const entries = await files.list(id, prefix);
      signal.throwIfAborted();
      return entries.filter(entry => entry.objectId).map(({ path: name }) => {
        if (!name.startsWith(prefix)) throw new ExtensionError(503, "文件列表范围无效", "EXTENSION_FILE_LIST_INVALID");
        return relativePath(name.slice(root.length));
      });
    },
    async delete(path) {
      await publish(store, files, row, signal, key(path, "delete"), null);
    },
  };
}
