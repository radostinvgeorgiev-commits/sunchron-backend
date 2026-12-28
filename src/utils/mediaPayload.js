// Canonical base64 and lightweight declared-container checks before a paid
// adapter. These are bounded signature checks, not full decoding/OCR.
export function decodeCanonicalBase64(value) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(value) ||
    value.length % 4 === 1 ||
    (value.includes("=") && value.length % 4 !== 0)
  )
    return null;
  const bytes = Buffer.from(value, "base64");
  if (
    bytes.toString("base64").replace(/=+$/u, "") !== value.replace(/=+$/u, "")
  )
    return null;
  return bytes.length ? bytes : null;
}

const ascii = (bytes, start, end) => bytes.toString("ascii", start, end);
export function declaredMediaSignature(bytes, type) {
  if (!Buffer.isBuffer(bytes)) return false;
  switch (type) {
    case "image/png":
      return bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/jpeg":
      return (
        bytes.length >= 3 &&
        bytes[0] === 255 &&
        bytes[1] === 216 &&
        bytes[2] === 255
      );
    case "image/webp":
      return ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";
    case "application/pdf":
      return ascii(bytes, 0, 5) === "%PDF-";
    case "audio/webm":
      return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
      return ascii(bytes, 4, 8) === "ftyp";
    case "audio/ogg":
      return ascii(bytes, 0, 4) === "OggS";
    case "audio/wav":
    case "audio/x-wav":
      return ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WAVE";
    case "audio/aac":
      return (
        bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0
      );
    case "audio/mpeg":
      return (
        ascii(bytes, 0, 3) === "ID3" ||
        (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
      );
    default:
      return false;
  }
}
