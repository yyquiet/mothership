import { SkillLimitError } from "../errors";
import { Buffer } from "node:buffer";
import { crc32 } from "node:zlib";
import { Readable } from "node:stream";
import { PublicationError } from "@mothership/publications";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import { ZipFile as ZipOutput } from "yazl";
import { requireSkillPath, skillLimits } from "./definition";

/** A checked upload member, read on demand while processing one package. */
export type UploadFile = {
  path: string; size: number; directory?: boolean; bytes: () => Promise<Buffer>;
};

/** Lists and bounds archive members before decompressing any file. */
export async function openSkillZip(file: File) {
  const input = Buffer.from(await file.arrayBuffer());
  const archive = await new Promise<ZipFile>((resolve, reject) => {
    fromBuffer(input, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, zip) =>
      error ? reject(error) : resolve(zip));
  }).catch(() => { throw new PublicationError(422, "ZIP 格式无效", "SKILL_ZIP_INVALID"); });
  try {
    if (archive.entryCount > skillLimits.files * skillLimits.packages * 2)
      throw new PublicationError(422, "ZIP 包含过多条目", "SKILL_ZIP_ENTRIES_LIMIT");
    let size = 0;
    const files = await new Promise<UploadFile[]>((resolve, reject) => {
      const files: UploadFile[] = [];
      archive.on("error", reject);
      archive.on("end", () => resolve(files));
      archive.on("entry", (entry: Entry) => {
        try {
          const directory = entry.fileName.endsWith("/");
          const path = requireSkillPath(directory ? entry.fileName.slice(0, -1) : entry.fileName);
          const unixType = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (unixType !== 0 && unixType !== (directory ? 0o040000 : 0o100000))
            throw new PublicationError(422, "ZIP 包含符号链接或特殊文件", "SKILL_ZIP_SPECIAL_FILE");
          if (entry.isEncrypted()) throw new PublicationError(422, "ZIP 包含加密文件", "SKILL_ZIP_ENCRYPTED");
          if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 ||
              directory && entry.uncompressedSize !== 0)
            throw new PublicationError(422, "ZIP 文件大小无效", "SKILL_ZIP_SIZE_INVALID");
          size += entry.uncompressedSize;
          if (size > skillLimits.batch) throw new SkillLimitError("SKILL_ZIP_SIZE_LIMIT", { maxBytes: skillLimits.batch });
          files.push({ path, size: entry.uncompressedSize, directory, bytes: () => readEntry(archive, entry) });
          archive.readEntry();
        } catch (error) { reject(error); }
      });
      archive.readEntry();
    });
    return { files, close: () => archive.close() };
  } catch (error) {
    archive.close();
    if (error instanceof PublicationError) throw error;
    throw new PublicationError(422, "ZIP 包含无效条目", "SKILL_ZIP_ENTRY_INVALID");
  }
}

async function readEntry(archive: ZipFile, entry: Entry) {
  const source = await new Promise<Readable>((resolve, reject) => {
    archive.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream as Readable));
  }).catch(() => { throw new PublicationError(422, "无法读取 ZIP 文件", "SKILL_ZIP_READ_FAILED"); });
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of source) {
      size += chunk.length;
      if (size > entry.uncompressedSize || size > skillLimits.file) throw new Error();
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    if (size !== entry.uncompressedSize || crc32(bytes) !== entry.crc32) throw new Error();
    return bytes;
  } catch {
    throw new PublicationError(422, "ZIP 文件校验失败", "SKILL_ZIP_CHECK_FAILED");
  }
}

/** Streams a ZIP with one root directory and independently verified file contents. */
export function skillZip(name: string, files: { path: string; bytes: Buffer }[]) {
  const zip = new ZipOutput();
  const stream = zip.outputStream as Readable;
  zip.on("error", (error) => stream.destroy(error));
  for (const { path, bytes } of files) zip.addBuffer(bytes, name + "/" + requireSkillPath(path));
  zip.end();
  return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array<ArrayBuffer>>;
}
