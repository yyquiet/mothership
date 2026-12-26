import { inflateSync } from "node:zlib";

const maxDimension = 2048;
const dimensions = (width: number, height: number) =>
  width > 0 && height > 0 && width <= maxDimension && height <= maxDimension;

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** Only the fixed-size prefix is needed to budget a static raster before decoding. */
export function themeImagePixels(bytes: Buffer, format: "png" | "webp") {
  if (bytes.length < 24) return 0;
  let width: number, height: number;
  if (format === "png") {
    if (!bytes.subarray(0, 8).equals(pngSignature) || bytes.toString("latin1", 12, 16) !== "IHDR") return 0;
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else {
    if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return 0;
    const type = bytes.toString("latin1", 12, 16);
    if (bytes.length < (type === "VP8L" ? 25 : 30)) return 0;
    switch (type) {
      case "VP8X":
        width = bytes.readUIntLE(24, 3) + 1;
        height = bytes.readUIntLE(27, 3) + 1;
        break;
      case "VP8L": {
        const header = bytes.readUInt32LE(21);
        width = (header & 0x3fff) + 1;
        height = ((header >>> 14) & 0x3fff) + 1;
        break;
      }
      case "VP8 ":
        width = bytes.readUInt16LE(26);
        height = bytes.readUInt16LE(28);
        break;
      default: return 0;
    }
  }
  return dimensions(width, height) ? width * height : 0;
}

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});
function crc32(bytes: Buffer, start: number, end: number) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]!) & 255]!;
  return (crc ^ 0xffffffff) >>> 0;
}

const pngModes: Partial<Record<number, { channels: number; depths: readonly number[] }>> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
function paeth(left: number, above: number, corner: number) {
  const prediction = left + above - corner;
  const a = Math.abs(prediction - left), b = Math.abs(prediction - above), c = Math.abs(prediction - corner);
  return a <= b && a <= c ? left : b <= c ? above : corner;
}

function validPng(bytes: Buffer) {
  if (!bytes.subarray(0, 8).equals(pngSignature) || bytes.length < 45 ||
    bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR") return false;
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  const depth = bytes[24]!, color = bytes[25]!, interlace = bytes[28]!;
  const mode = pngModes[color];
  if (!dimensions(width, height) || !mode?.depths.includes(depth) || bytes[26] || bytes[27] || interlace > 1) return false;

  const parts: Buffer[] = [];
  const colorspace = new Set<string>();
  let paletteSize = 0, transparency = false, ended = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes, offset + 4, end) !== bytes.readUInt32BE(end)) return false;
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "IHDR" && offset === 8) {
      // The fixed header was checked above.
    } else if (["sRGB", "gAMA", "cHRM"].includes(type) && !paletteSize && !parts.length && !colorspace.has(type)) {
      if (type === "sRGB" ? length !== 1 || bytes[offset + 8]! > 3 :
        type === "gAMA" ? length !== 4 || !bytes.readUInt32BE(offset + 8) : length !== 32) return false;
      colorspace.add(type);
    } else if (type === "PLTE" && !parts.length && !paletteSize && !transparency) {
      paletteSize = length / 3;
      if (color === 0 || color === 4 || !Number.isInteger(paletteSize) || paletteSize < 1 ||
        paletteSize > (color === 3 ? 2 ** depth : 256)) return false;
    } else if (type === "tRNS" && !parts.length && !transparency) {
      const start = offset + 8;
      if (color === 3 ? !length || length > paletteSize
        : color === 0 ? length !== 2 || bytes.readUInt16BE(start) >= 2 ** depth
        : color === 2 ? length !== 6 || [0, 2, 4].some(i => bytes.readUInt16BE(start + i) >= 2 ** depth)
        : true) return false;
      transparency = true;
    } else if (type === "IDAT") {
      if (color === 3 && !paletteSize) return false;
      parts.push(bytes.subarray(offset + 8, end));
    } else if (type === "IEND" && !length && end + 4 === bytes.length && parts.length) {
      ended = true;
      break;
    } else {
      return false;
    }
    offset = end + 4;
  }
  if (!ended) return false;

  const passes = (interlace ? adam7 : [[0, 0, 1, 1]] as const).map(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx), rows = Math.ceil((height - y) / dy);
    return { columns, rows, rowBytes: Math.ceil(columns * mode.channels * depth / 8) };
  }).filter(({ columns, rows }) => columns > 0 && rows > 0);
  const expected = passes.reduce((sum, { rows, rowBytes }) => sum + rows * (rowBytes + 1), 0);
  const compressed = Buffer.concat(parts);
  // Bound inflation by the exact scanline size and require the whole zlib stream to be consumed.
  const inflated = inflateSync(compressed, { maxOutputLength: expected, info: true }) as unknown as
    { buffer: Buffer; engine: { bytesWritten: number } };
  const raw = inflated.buffer;
  if (raw.length !== expected || inflated.engine.bytesWritten !== compressed.length) return false;

  let offset = 0;
  for (const { columns, rows, rowBytes } of passes) {
    let previous: Buffer = Buffer.alloc(rowBytes);
    for (let y = 0; y < rows; y++) {
      const filter = raw[offset++]!;
      if (filter > 4) return false;
      if (color === 3) {
        const row = raw.subarray(offset, offset + rowBytes);
        for (let i = 0; i < row.length; i++) {
          const left = i ? row[i - 1]! : 0, above = previous[i]!, corner = i ? previous[i - 1]! : 0;
          row[i] = row[i]! + (filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? above :
            filter === 3 ? (left + above) >>> 1 : paeth(left, above, corner));
        }
        for (let x = 0; x < columns; x++) {
          const bit = x * depth;
          if (((row[bit >>> 3]! >>> (8 - depth - (bit & 7))) & ((1 << depth) - 1)) >= paletteSize) return false;
        }
        previous = row;
      }
      offset += rowBytes;
    }
  }
  return true;
}

function validWebp(bytes: Buffer) {
  if (bytes.length < 20 || bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.readUInt32LE(4) !== bytes.length - 8 || bytes.toString("latin1", 8, 12) !== "WEBP") return false;

  let canvas: { width: number; height: number; alpha: boolean } | undefined;
  let alpha: Buffer | undefined;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = bytes.toString("latin1", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + length, next = end + (length & 1);
    if (next > bytes.length || (next !== end && bytes[end] !== 0)) return false;
    const chunk = bytes.subarray(offset + 8, end);

    if (type === "VP8X" && offset === 12 && length === 10) {
      if ((chunk.readUInt32LE(0) & ~0x10) !== 0) return false;
      canvas = { width: chunk.readUIntLE(4, 3) + 1, height: chunk.readUIntLE(7, 3) + 1, alpha: !!(chunk[0]! & 0x10) };
      if (!dimensions(canvas.width, canvas.height)) return false;
    } else if (type === "ALPH" && canvas?.alpha && !alpha && length > 1) {
      const flags = chunk[0]!;
      const compression = flags & 3;
      if ((flags & 0xc0) || ((flags >>> 4) & 3) > 1 || compression > 1 ||
        (!compression && length !== 1 + canvas.width * canvas.height)) return false;
      alpha = chunk;
    } else if (type === "VP8 " || type === "VP8L") {
      if (next !== bytes.length) return false;
      let width: number, height: number, hasAlpha: boolean;
      if (type === "VP8 ") {
        if (length <= 10 || chunk.readUIntBE(3, 3) !== 0x9d012a) return false;
        const tag = chunk.readUIntLE(0, 3);
        const partition = tag >>> 5;
        if ((tag & 1) || !(tag & 0x10) || ((tag >>> 1) & 7) > 3 || !partition || partition + 10 >= length) return false;
        width = chunk.readUInt16LE(6);
        height = chunk.readUInt16LE(8);
        hasAlpha = !!alpha;
      } else {
        if (alpha || length <= 5 || chunk[0] !== 0x2f) return false;
        const header = chunk.readUInt32LE(1);
        if (header >>> 29) return false;
        width = (header & 0x3fff) + 1;
        height = ((header >>> 14) & 0x3fff) + 1;
        hasAlpha = !!(header & 0x10000000);
      }
      return dimensions(width, height) &&
        (!canvas || (canvas.width === width && canvas.height === height && canvas.alpha === hasAlpha));
    } else {
      return false;
    }
    offset = next;
  }
  return false;
}

/** Accept only bounded static raster containers, with no metadata, animation or trailing bytes. */
export function validThemeImage(bytes: Buffer, format: "png" | "webp") {
  try {
    return format === "png" ? validPng(bytes) : validWebp(bytes);
  } catch {
    return false;
  }
}
