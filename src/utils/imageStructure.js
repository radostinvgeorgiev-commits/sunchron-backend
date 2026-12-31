import { crc32, inflateSync } from "node:zlib";
import { declaredMediaSignature } from "./mediaPayload.js";

// Is a picture the provider returned whole enough to be shown? PNG is decoded
// down to its rows; JPEG and WebP are walked segment by segment to their end.
// The page still decodes the picture in the browser before it claims success.
const MAX_PIXELS = 20_000_000;
const sizeFits = (width, height) => width > 0 && height > 0 && width * height <= MAX_PIXELS;

const PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// Start and step of each Adam7 pass: x, y, dx, dy.
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function wholePng(bytes) {
  let offset = 8;
  let header = null;
  let palette = false;
  const data = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length || crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return false;
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, end - 4);
    if (!header && type !== "IHDR") return false;
    if (type === "IHDR") {
      if (header || length !== 13) return false;
      header = {
        width: body.readUInt32BE(0), height: body.readUInt32BE(4),
        depth: body[8], color: body[9], interlace: body[12],
      };
    } else if (type === "PLTE") palette = true;
    else if (type === "IDAT") data.push(body);
    else if (type === "IEND") return end === bytes.length && wholePngRows(header, palette, data);
    offset = end;
  }
  return false;
}

function wholePngRows({ width, height, depth, color, interlace }, palette, data) {
  const channels = PNG_CHANNELS[color];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth) || interlace > 1 || !data.length) return false;
  if ((color === 3 && !palette) || !sizeFits(width, height)) return false;
  const passes = (interlace ? ADAM7 : [[0, 0, 1, 1]])
    .map(([x, y, dx, dy]) => [Math.ceil((width - x) / dx), Math.ceil((height - y) / dy)])
    .filter(([w, h]) => w > 0 && h > 0)
    .map(([w, h]) => [1 + Math.ceil((w * channels * depth) / 8), h]);
  const expected = passes.reduce((sum, [row, rows]) => sum + row * rows, 0);
  const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
  if (pixels.length !== expected) return false;
  let at = 0;
  for (const [row, rows] of passes) {
    for (let index = 0; index < rows; index++, at += row) if (pixels[at] > 4) return false;
  }
  return true;
}

function wholeJpeg(bytes) {
  let offset = 2;
  let frame = false;
  let quantization = false;
  let huffman = false;
  let scans = 0;
  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) return false;
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    if (marker === 0xd9) return offset + 2 === bytes.length && scans > 0;
    if (offset + 4 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (length < 8 || !sizeFits(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5))) return false;
      frame = true;
    } else if (marker === 0xdb) quantization = true;
    else if (marker === 0xc4) huffman = true;
    offset = end;
    if (marker !== 0xda) continue;
    if (!frame || !quantization || !huffman) return false;
    // Coded pixels run to the next marker that is not stuffing or a restart.
    const start = offset;
    while (offset + 1 < bytes.length) {
      const next = bytes[offset + 1];
      if (bytes[offset] === 0xff && next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
      offset++;
    }
    if (offset === start) return false;
    scans++;
  }
  return false;
}

function wholeWebp(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
  let offset = 12;
  let picture = false;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString("ascii", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (body.length !== length) return false;
    if (type === "VP8 ") {
      if (length < 10 || body[0] & 1 || body.readUIntBE(3, 3) !== 0x9d012a) return false;
      if ((body.readUIntLE(0, 3) >> 5) + 10 > length) return false;
      if (!sizeFits(body.readUInt16LE(6) & 0x3fff, body.readUInt16LE(8) & 0x3fff)) return false;
      picture = true;
    } else if (type === "VP8L") {
      if (length < 6 || body[0] !== 0x2f || body[4] >> 5) return false;
      const bits = body.readUInt32LE(1);
      if (!sizeFits((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)) return false;
      picture = true;
    }
    offset += 8 + length + (length % 2);
  }
  return picture && offset === bytes.length;
}

const WHOLE = { "image/png": wholePng, "image/jpeg": wholeJpeg, "image/webp": wholeWebp };

export function isDecodableImage(bytes, mimeType) {
  if (!Object.hasOwn(WHOLE, mimeType) || !declaredMediaSignature(bytes, mimeType)) return false;
  try {
    return WHOLE[mimeType](bytes);
  } catch {
    return false;
  }
}
