import { expect, test } from "bun:test";
import { createS3ObjectStore } from "@mothership/oss";
import { extensionStorage } from "../storage";

// 通过真实 S3 适配器的传输边界验证大小、取消和错误分类，不写入运行环境。
function storageFixture() {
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
      const bytes = objects.get(input.Key);
      if (!bytes) throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
      const Body = new ReadableStream({ start(output) { output.enqueue(bytes); output.close(); } });
      return { ...success, ContentLength: bytes.length, Body };
    },
  });
  const id = crypto.randomUUID();
  return { controller, store, id, storage: extensionStorage(store, id, controller.signal, true) };
}

test("同安装内文件空间独立，读写删除分别授权", async () => {
  const { storage, store, controller, id } = storageFixture();
  const files = extensionStorage(store, id, controller.signal, true, "docs", ["read", "write"]);
  await storage.write("shared", "默认");
  expect(await files.read("shared")).toBeNull();
  await files.write("shared", "文档");
  expect(await storage.read("shared")).toBe("默认");
  await expect(files.delete("shared")).rejects.toMatchObject({ status: 403, code: "EXTENSION_FILE_ACCESS_DENIED" });
  const writeOnly = extensionStorage(store, id, controller.signal, true, "docs", ["write"]);
  await expect(writeOnly.read("shared")).rejects.toMatchObject({ status: 403, code: "EXTENSION_FILE_ACCESS_DENIED" });
  await expect(writeOnly.list()).rejects.toMatchObject({ status: 403, code: "EXTENSION_FILE_ACCESS_DENIED" });
  expect(await files.read("shared")).toBe("文档");
});
test("二进制、空文件与缺失文件有不同语义，越界写入不能覆盖原文", async () => {
  const { storage } = storageFixture();
  const path = "docs/页面.md";
  expect(await storage.read(path)).toBeNull();
  await storage.write(path, "");
  expect(await storage.read(path)).toBe("");
  expect(await storage.exists(path)).toBe(true);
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
  expect(await storage.exists(path)).toBe(false);
  expect(await storage.readBytes(path)).toBeNull();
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
