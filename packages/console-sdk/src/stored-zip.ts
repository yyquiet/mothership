import { crc32 } from "node:zlib";
import { ContractError } from "./schema";

const allowed = ["manifest.json", "contracts.json", "server.mjs", "web.mjs"];

function invalid(): never {
  throw new ContractError("extension.zip", "Invalid ZIP entry", "SDK_ARCHIVE_ENTRY");
}

/** 只读取单卷、无压缩、无数据描述符的普通文件。不解压或根据上传方声明的大小分配内存。 */
export function readStoredZip(bytes: Uint8Array) {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = zip.length - 22;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50) throw new TypeError("Invalid ZIP");
  const count = zip.readUInt16LE(end + 10);
  const directory = zip.readUInt32LE(end + 16);
  if (zip.readUInt32LE(end + 4) !== 0 || zip.readUInt16LE(end + 8) !== count || count > allowed.length ||
      directory + zip.readUInt32LE(end + 12) !== end || zip.readUInt16LE(end + 20) !== 0) invalid();

  const files = new Map<string, Uint8Array>();
  const ranges: { start: number; end: number }[] = [];
  let cursor = directory;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || zip.readUInt32LE(cursor) !== 0x02014b50) invalid();
    const flags = zip.readUInt16LE(cursor + 8);
    const size = zip.readUInt32LE(cursor + 20);
    const nameSize = zip.readUInt16LE(cursor + 28);
    const attrs = zip.readUInt32LE(cursor + 38);
    const local = zip.readUInt32LE(cursor + 42);
    // 仅允许 UTF-8 标志和普通文件。拒绝扩展字段中的路径、ZIP64 大小等其他解释。
    if ((flags & ~0x800) || zip.readUInt16LE(cursor + 10) !== 0 || size !== zip.readUInt32LE(cursor + 24) ||
        zip.readUInt16LE(cursor + 30) !== 0 || zip.readUInt16LE(cursor + 34) !== 0 ||
        (attrs & 0x10) || ![0, 8].includes(attrs >>> 28)) invalid();
    const name = zip.subarray(cursor + 46, cursor + 46 + nameSize).toString("latin1");
    if (!allowed.includes(name) || files.has(name)) invalid();

    // 从所需版本到文件名长度，两个头中的标志、压缩方式、时间、CRC 和大小必须逐项一致。
    const data = local + 30 + nameSize;
    if (data + size > directory || zip.readUInt32LE(local) !== 0x04034b50 ||
        !zip.subarray(local + 4, local + 28).equals(zip.subarray(cursor + 6, cursor + 30)) ||
        zip.readUInt16LE(local + 28) !== 0 || zip.subarray(local + 30, data).toString("latin1") !== name) invalid();
    const content = zip.subarray(data, data + size);
    if (crc32(content) !== zip.readUInt32LE(cursor + 16)) invalid();
    files.set(name, content);
    ranges.push({ start: local, end: data + size });
    cursor += 46 + nameSize + zip.readUInt16LE(cursor + 32);
  }
  // 目录顺序不影响内容，但不允许文件重叠或夹带未登记的本地条目。
  let next = 0;
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    if (range.start !== next) invalid();
    next = range.end;
  }
  if (next !== directory || cursor !== end) invalid();
  return files;
}
