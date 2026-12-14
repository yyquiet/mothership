import { createHash } from "node:crypto";

export const limits = { compressed: 32 * 1024 * 1024, json: 64 * 1024 * 1024, files: 4096 };
export const sources = [
  "src/supervisor/runtime.mjs", "src/supervisor/dsh.mjs", "src/supervisor/native-entry.mjs",
  "src/instance/storage.mjs", "src/transport/channel.mjs", "src/transport/platform.mjs",
];

export const sha256 = data => createHash("sha256").update(data).digest("hex");
export const fingerprint = key => sha256(key.export({ type: "spki", format: "der" }));

/** Explicit order and domain separation keep the signature independent of JSON object key order. */
export function signedFields(release) {
  const { format, bootstrapApi, dshVersion, sha256, bytes, baseSha256, keyId, url, sequence } = release;
  return Buffer.from(JSON.stringify(["mothership-local-runtime-v1", format, bootstrapApi, dshVersion,
    sha256, bytes, baseSha256, keyId, url, sequence]));
}

export function portableName(name) {
  return /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}$/.test(name) && !name.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|^node_modules$/i.test(name);
}

/** Check the entire file set before creating any paths, including aliases on case-insensitive volumes. */
export function checkFiles(files) {
  if (!Array.isArray(files) || files.length > limits.files) throw new Error("Invalid runtime file count.");
  const paths = new Map();
  for (const file of files) {
    if (!Array.isArray(file) || file.length !== 2 || typeof file[0] !== "string" || typeof file[1] !== "string")
      throw new Error("Invalid runtime entry.");
    const [path] = file;
    if (path.length > 240 || (!sources.includes(path) && !path.startsWith("managed/")))
      throw new Error("Unexpected runtime file.");
    const parts = path.split("/");
    if (parts.length > 16 || !parts.every(portableName)) throw new Error("Invalid runtime path.");
    let prefix = "";
    for (const part of parts) {
      prefix += part;
      const key = prefix.toLowerCase();
      const prior = paths.get(key);
      if (prior && (prior !== prefix + "/" || prefix === path)) throw new Error("Conflicting runtime files.");
      paths.set(key, prefix === path ? prefix : prefix + "/");
      prefix += "/";
    }
  }
  if (sources.some(path => !paths.has(path))) throw new Error("Runtime files are missing.");
}
