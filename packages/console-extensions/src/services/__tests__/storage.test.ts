import { expect, test } from "bun:test";
import { createS3ObjectStore } from "@mothership/oss";
import { Readable } from "node:stream";
import { storageFor, transferFile } from "../storage";
import { GenerationScope } from "../lifecycle/scope";
import { fileTickets } from "../file-tickets";

// 通过真实 S3 适配器的传输边界验证大小、取消和错误分类，不写入运行环境。
function storageFixture(failHead = false, source?: Readable | ReadableStream<Uint8Array>) {
  const objects = new Map<string, Uint8Array>();
  const controller = new AbortController();
  const store = createS3ObjectStore({ endpoint: new URL("http://localhost:1"), region: "test", bucket: "test",
    accessKey: "test", secretKey: "test", forcePathStyle: true }, {
    async send(command) {
      const { input } = command as { input: { Key: string; Body?: Uint8Array } };
      const success = { $metadata: { httpStatusCode: 200 } };
      if (command.constructor.name === "DeleteObjectCommand") {
        objects.delete(input.Key);
        return success;
      }
      if (input.Body) {
        objects.set(input.Key, input.Body);
        return success;
      }
      if (failHead && command.constructor.name === "HeadObjectCommand") throw new Error("unavailable");
      const bytes = objects.get(input.Key);
      if (!bytes) throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
      const Body = source ?? new ReadableStream({ start(output) { output.enqueue(bytes); output.close(); } });
      return { ...success, ContentLength: bytes.length, Body };
    },
  });
  const id = crypto.randomUUID();
  const index = new Map<string, string | null>();
  const versions = new Map<string, number>();
  const files: Parameters<typeof storageFor>[1] = {
    async lookup(_, path) { return index.get(path); },
    async referenced(_, path, objectId) { return index.get(path) === objectId; },
    async version(_, path) { return versions.get(path)?.toString() ?? null; },
    async replace(_, path, objectId) {
      const previous = index.get(path);
      index.set(path, objectId);
      if (previous !== objectId) versions.set(path, (versions.get(path) ?? 0) + 1);
      return previous;
    },
    async list(_, prefix) {
      return [...index].filter(([path]) => path.startsWith(prefix)).map(([path, objectId]) => ({ path, objectId }));
    },
  };
  const row = { id, generation: crypto.randomUUID() };
  const open = (space: string, permissions: ("read" | "write" | "delete")[]) =>
    storageFor(store, files, row, controller.signal, true, {
      capabilities: { storage: { [space]: { permissions } } },
    }, { space })!;
  return { controller, open, store, row, files, id, index, objects, storage: open("default", ["read", "write", "delete"]) };
}

test.each(["web", "node"])("%s 下载取消在底层完成前不释放重启计数，超时重试不重复取消", async kind => {
  const wait = Promise.withResolvers<void>();
  let cancels = 0;
  const source = kind === "web" ? new ReadableStream<Uint8Array>({ cancel() { cancels++; return wait.promise; } }) :
    new Readable({ read() {}, destroy(error, callback) { cancels++; void wait.promise.then(() => callback(error)); } });
  const { store, row, files, index, objects } = storageFixture(false, source);
  const scope = new GenerationScope();
  index.set("data", "original");
  const object = "console-extension-blobs/" + row.id + "/original";
  objects.set(object, Uint8Array.of(1));
  const get = (owner: GenerationScope, track: (s: AbortSignal) => void) =>
    transferFile(store, files, row, { method: "GET", object, size: 1, path: "data" },
      new Request("https://test.invalid/"), owner, track, async () => {});
  let active = false;
  const response = await get(scope, signal => {
    active = true;
    signal.addEventListener("abort", () => { active = false; });
  });
  expect(response).toBeInstanceOf(Response);
  try {
    expect(await scope.retire(20)).toBe("storage");
    expect(await scope.retire(20)).toBe("storage");
    const other = storageFixture();
    other.index.set("data", "original");
    const second = "console-extension-blobs/" + other.id + "/original";
    other.objects.set(second, Uint8Array.of(2));
    const isolated = new GenerationScope();
    const download = await transferFile(other.store, other.files, other.row, { method: "GET", path: "data", size: 1, object: second },
      new Request("https://test.invalid/"), isolated, () => {}, async () => {});
    if (!(download instanceof Response)) throw Error("missing download");
    expect(await download.bytes()).toEqual(Uint8Array.of(2));
    expect(await isolated.retire()).toBeUndefined();
    expect(active).toBe(true);
    expect(cancels).toBe(1);
    await expect(get(scope, () => {})).rejects.toMatchObject({ status: 403 });
  } finally { wait.resolve(); }
  expect(await scope.retire()).toBeUndefined();
  expect(active).toBe(false);
  expect(cancels).toBe(1);
});

test("对象存储故障不能伪装成文件缺失", async () => {
  const { storage } = storageFixture(true);
  await storage.write("file", "test");
  await expect(storage.stat("file")).rejects.toThrow();
});

test.each(["default", "docs"])("%s 只读写已提交索引，不读取、列举或回收同路径对象", async (space) => {
  const { open, id, index, objects } = storageFixture();
  const files = open(space, ["read", "write", "delete"]);
  const path = "目录/资料.txt";
  const key = space === "default" ? `console-extension-data/${id}/${path}` : `console-extension-spaces/${id}/docs/${path}`;
  const objectId = crypto.randomUUID();
  objects.set(key, Buffer.from("未收录"));
  expect(await files.read(path)).toBeNull();
  expect(await files.stat(path)).toBeNull();
  expect(await files.list()).toEqual([]);
  await files.delete(path);
  expect(objects.has(key)).toBe(true);
  index.set(key, objectId);
  objects.set(`console-extension-blobs/${id}/${objectId}`, Buffer.from("原文"));
  expect(await files.read(path)).toBe("原文");
  expect(await files.stat(path)).toEqual({ size: 6 });
  expect(await files.list("目录")).toEqual([path]);
  await files.write(path, "更新");
  expect(index.get(key)).not.toBe(objectId);
  expect(await files.read(path)).toBe("更新");
  await files.delete(path);
  expect(index.get(key)).toBeNull();
  expect(await files.list()).toEqual([]);
});

test("同安装内文件空间独立，读写删除分别授权", async () => {
  const { storage, open, id } = storageFixture();
  const files = open("docs", ["read", "write"]);
  await storage.write("shared", "默认");
  expect(await files.read("shared")).toBeNull();
  const named = open("console-extension-data", ["read", "write"]);
  expect(await named.read(id + "/shared")).toBeNull();
  await named.write(id + "/shared", "命名空间");
  expect(await named.list()).toEqual([id + "/shared"]);
  await files.write("shared", "文档");
  expect(await storage.read("shared")).toBe("默认");
  await expect(files.delete("shared")).rejects.toMatchObject({ status: 403, code: "EXTENSION_FILE_ACCESS_DENIED" });
  const writeOnly = open("docs", ["write"]);
  expect(files.createDownloadTicket).toBeUndefined();
  expect(files.createUploadTicket).toBeUndefined();
  await expect(files.stat("../secret")).rejects.toMatchObject({ status: 422 });
  await expect(writeOnly.stat("shared")).rejects.toMatchObject({ status: 403, code: "EXTENSION_FILE_ACCESS_DENIED" });
  await expect(writeOnly.read("shared")).rejects.toMatchObject({ status: 403, code: "EXTENSION_FILE_ACCESS_DENIED" });
  await expect(writeOnly.list()).rejects.toMatchObject({ status: 403, code: "EXTENSION_FILE_ACCESS_DENIED" });
  expect(await files.read("shared")).toBe("文档");
  expect(await files.list()).toEqual(["shared"]);
  await open("docs", ["delete"]).delete("shared");
  expect(await files.list()).toEqual([]);
  expect(await storage.read("shared")).toBe("默认");
});
test("二进制、空文件与缺失文件有不同语义，越界写入不能覆盖原文", async () => {
  const { storage } = storageFixture();
  const path = "docs/页面.md";
  expect(await storage.read(path)).toBeNull();
  await storage.write(path, "");
  expect(await storage.read(path)).toBe("");
  expect(await storage.stat(path)).toEqual({ size: 0 });
  await storage.write(path, "中文");
  const limit = 16 * 1024 * 1024;
  await expect(storage.write(path, "界".repeat(Math.ceil(limit / 3)))).rejects.toMatchObject({ status: 413, code: "EXTENSION_FILE_SIZE_LIMIT", params: { maxBytes: limit } });
  await expect(storage.write(path, new Uint8Array(limit + 1))).rejects.toMatchObject({ status: 413, code: "EXTENSION_FILE_SIZE_LIMIT", params: { maxBytes: limit } });
  expect(await storage.read(path)).toBe("中文");
  const data = new Uint8Array(limit);
  data[0] = 255;
  data[limit - 1] = 42;
  await storage.write(path, data);
  const bytes = await storage.readBytes(path);
  expect(bytes?.length).toBe(limit);
  expect(bytes?.at(-1)).toBe(42);
  await expect(storage.read(path)).rejects.toMatchObject({ status: 422, code: "EXTENSION_FILE_ENCODING_INVALID" });
  await storage.delete(path);
  await storage.delete(path);
  expect(await storage.stat(path)).toBeNull();
  expect(await storage.readBytes(path)).toBeNull();
});

test("文件凭证绑定安装与代次，上传不能重放，下载到期后不可重试", () => {
  let clock = 1000;
  const tickets = fileTickets(() => clock);
  const issue = tickets.issuer({ kind: "operation", id: "one", generation: "first", userId: "a", key: "upload" });
  const upload = issue({ method: "PUT", path: "file", size: 3, expectedVersion: null }).url.split("/").pop()!;
  const resolve = () => tickets.resolve(upload, "PUT", "one", "first");
  const ticket = resolve();
  expect(() => tickets.resolve(upload, "GET", "one", "first")).toThrow();
  expect(() => tickets.resolve(upload, "PUT", "two", "first")).toThrow();
  expect(() => tickets.resolve(upload, "PUT", "one", "second")).toThrow();
  tickets.consume(upload, ticket);
  expect(resolve).toThrow();
  expect(() => tickets.consume(upload, ticket)).toThrow();
  const download = issue({ method: "GET", path: "file", object: "version", size: 3 });
  const read = () => tickets.resolve(download.url.split("/").pop()!, "GET", "one", "first");
  expect(read().transfer).toMatchObject({ object: "version" });
  clock = download.expiresAt;
  expect(read).toThrow();
});

test("拒绝绝对路径、跨目录和编码别名，操作结束后不能复用存储", async () => {
  const { storage, controller } = storageFixture();
  for (const path of ["/", "/file", "../sibling", "a/../../file", "a/./b", "a//b", "a\\b", "a\0b", "%2e%2e/private", "C:/file", "界".repeat(330)]) {
    await expect(storage.write(path, "x")).rejects.toMatchObject({ status: 422 });
    await expect(storage.read(path)).rejects.toMatchObject({ status: 422 });
    await expect(storage.delete(path)).rejects.toMatchObject({ status: 422 });
    await expect(storage.list(path)).rejects.toMatchObject({ status: 422 });
  }
  await expect(storage.write("", "x")).rejects.toMatchObject({ status: 422 });
  controller.abort();
  await expect(storage.write("a", "new")).rejects.toMatchObject({ name: "AbortError" });
  await expect(storage.list()).rejects.toMatchObject({ name: "AbortError" });
});
