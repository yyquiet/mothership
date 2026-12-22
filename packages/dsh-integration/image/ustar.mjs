const block = 512;

/** Emits a fixed POSIX ustar header for one regular file. Staged output paths are controlled by the build. */
export function header(path, size, mode = 0o444, mtime = 0) {
  const bytes = Buffer.alloc(block);
  let name = path;
  if (path.length > 100) {
    const split = path.lastIndexOf("/", 155);
    if (split < 1 || path.length - split - 1 > 100) throw new Error("Archive path too long: " + path);
    bytes.write(path.slice(0, split), 345, 155, "ascii");
    name = path.slice(split + 1);
  }
  const octal = (value, offset, width) => bytes.write(value.toString(8).padStart(width - 1, "0"), offset, width - 1, "ascii");
  bytes.write(name, 0, 100, "ascii");
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(mtime, 136, 12);
  bytes.fill(0x20, 148, 156);
  bytes.write("0", 156, "ascii");
  bytes.write("ustar\0" + "00", 257, "ascii");
  octal(bytes.reduce((sum, byte) => sum + byte, 0), 148, 7);
  return bytes;
}
