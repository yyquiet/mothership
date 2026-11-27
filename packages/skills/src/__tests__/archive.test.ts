import { expect, test } from "bun:test";
import { ZipFile } from "yazl";
import { openSkillZip } from "../services/archive";
import { skillMetadata } from "../services/definition";

async function zip(path: string, data: string, mode = 0o100644) {
  const archive = new ZipFile();
  archive.addBuffer(Buffer.from(data), path, { mode, compress: true });
  archive.end();
  const chunks: Buffer[] = [];
  for await (const bytes of archive.outputStream as import("node:stream").Readable) chunks.push(bytes);
  return Buffer.concat(chunks);
}

function uploaded(bytes: Buffer) {
  return new File([new Uint8Array(bytes)], "skill.zip");
}

test("ZIP manifests reject declared symbolic links without opening the member", async () => {
  const bytes = await zip("review/notes.txt", "SKILL.md", 0o120777);
  await expect(openSkillZip(uploaded(bytes))).rejects.toThrow("符号链接");
});

test("ZIP manifests reject unsafe archive names before reading member bytes", async () => {
  const bytes = await zip("aa/out.txt", "example");
  // Keep the record size unchanged so the malformed path reaches the member validator.
  for (const offset of [bytes.indexOf("aa/out.txt"), bytes.lastIndexOf("aa/out.txt")])
    bytes.write("../out.txt", offset);
  await expect(openSkillZip(uploaded(bytes))).rejects.toThrow("无效条目");
});

test("ZIP manifests enforce the aggregate decompression limit from member headers", async () => {
  const bytes = await zip("review/notes.txt", "example");
  const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bytes.writeUInt32LE(200 * 1024 * 1024 + 1, central + 24);
  await expect(openSkillZip(uploaded(bytes))).rejects.toThrow("ZIP 解压后超过 200 MiB");
});

test("ZIP member bytes are rejected when the recorded checksum differs", async () => {
  const bytes = await zip("review/notes.txt", "example");
  const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bytes.writeUInt32LE(0, central + 16);
  const archive = await openSkillZip(uploaded(bytes));
  try { await expect(archive.files[0]!.bytes()).rejects.toThrow("校验失败"); }
  finally { archive.close(); }
});

test("Skill metadata delimiters match the pinned DSH parser and complex YAML stays readable", () => {
  const source = "---\r\nname: 1-guide\r\ndescription: >-\r\n  A short description\r\n---\r\n";
  expect(skillMetadata(Buffer.from(source), "1-guide")).toEqual({ name: "1-guide", description: "A short description" });
  for (const invalid of ["\ufeff" + source, source.replace("---\r\n", "--- \r\n"), source.replace(/---\r\n$/, "--- \r\n")])
    expect(() => skillMetadata(Buffer.from(invalid), "1-guide")).toThrow();
});
