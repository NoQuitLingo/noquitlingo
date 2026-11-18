export type DictionaryMediaInfo = {
  mime: string;
  kind: "image" | "font" | "audio";
  pixels?: number;
  fontBytes?: number;
};
export const PRESENTATION_MEDIA_LIMITS = Object.freeze({
  bytes: 64 * 1024 * 1024,
  pixels: 32 * 1024 * 1024,
  imageSide: 4096,
  // Preserve the old 2048 x 2048 per-frame allocation ceiling, not its aspect ratio.
  imagePixels: 4 * 1024 * 1024,
  fontBytes: 4 * 1024 * 1024,
  fontDecodedBytes: 8 * 1024 * 1024,
});
/** Header checks plus nosniff MIME are an admission gate, not a replacement for
 * platform decoder validation. HTML/SVG/unknown bytes are never served as media. */
export function dictionaryMediaInfo(
  path: string,
  bytes: Uint8Array,
): DictionaryMediaInfo | undefined {
  if (bytes.length < 12 || bytes.length > 8 * 1024 * 1024) return;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  const image = (
    mime: string,
    width: number,
    height: number,
    frames = 1,
  ): DictionaryMediaInfo | undefined =>
    width > 0 &&
    height > 0 &&
    width <= PRESENTATION_MEDIA_LIMITS.imageSide &&
    height <= PRESENTATION_MEDIA_LIMITS.imageSide &&
    width * height <= PRESENTATION_MEDIA_LIMITS.imagePixels &&
    width * height * frames <= PRESENTATION_MEDIA_LIMITS.pixels
      ? { mime, kind: "image", pixels: width * height * frames }
      : undefined;
  if (
    /\.png$/i.test(path) &&
    bytes.length >= 33 &&
    bytes[0] === 137 &&
    text(1, 3) === "PNG" &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10 &&
    d.getUint32(8) === 13 &&
    text(12, 4) === "IHDR"
  ) {
    for (let p = 8; p + 12 <= bytes.length;) {
      const length = d.getUint32(p);
      if (p + 12 + length > bytes.length || text(p + 4, 4) === "acTL") return;
      p += 12 + length;
    }
    return image("image/png", d.getUint32(16), d.getUint32(20));
  }
  if (/\.jpe?g$/i.test(path) && bytes[0] === 255 && bytes[1] === 216) {
    let offset = 2;
    while (offset + 9 < Math.min(bytes.length, 64 * 1024)) {
      if (bytes[offset++] !== 255) return;
      while (bytes[offset] === 255 && offset < bytes.length) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218) return;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) return;
      const length = d.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) return;
      if (
        [
          192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207,
        ].includes(marker) &&
        length >= 8
      )
        return image(
          "image/jpeg",
          d.getUint16(offset + 5),
          d.getUint16(offset + 3),
        );
      offset += length;
    }
    return;
  }
  if (
    /\.gif$/i.test(path) &&
    bytes.length >= 13 &&
    ["GIF87a", "GIF89a"].includes(text(0, 6))
  ) {
    let offset = 13 + (bytes[10] & 128 ? 3 * (1 << ((bytes[10] & 7) + 1)) : 0);
    let frames = 0;
    const skipBlocks = () => {
      while (offset < bytes.length) {
        const size = bytes[offset++];
        if (!size) return true;
        offset += size;
        if (offset > bytes.length) return false;
      }
      return false;
    };
    while (offset < bytes.length) {
      const marker = bytes[offset++];
      if (marker === 59)
        return frames
          ? image(
              "image/gif",
              d.getUint16(6, true),
              d.getUint16(8, true),
              frames,
            )
          : undefined;
      if (marker === 33) {
        offset++;
        if (!skipBlocks()) return;
      } else if (marker === 44) {
        if (++frames > 8 || offset + 9 > bytes.length) return;
        if (
          !image(
            "image/gif",
            d.getUint16(offset + 4, true),
            d.getUint16(offset + 6, true),
          ) ||
          d.getUint16(offset, true) + d.getUint16(offset + 4, true) >
            d.getUint16(6, true) ||
          d.getUint16(offset + 2, true) + d.getUint16(offset + 6, true) >
            d.getUint16(8, true)
        )
          return;
        const packed = bytes[offset + 8];
        offset += 9 + (packed & 128 ? 3 * (1 << ((packed & 7) + 1)) : 0);
        offset++;
        if (!skipBlocks()) return;
      } else return;
    }
    return;
  }
  if (
    /\.webp$/i.test(path) &&
    bytes.length >= 30 &&
    text(0, 4) === "RIFF" &&
    text(8, 4) === "WEBP"
  ) {
    if (text(12, 4) === "VP8X" && !(bytes[20] & 2))
      return image(
        "image/webp",
        1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16),
        1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16),
      );
    if (text(12, 4) === "VP8 " && text(23, 3) === "\u009d\u0001\u002a")
      return image(
        "image/webp",
        d.getUint16(26, true) & 16383,
        d.getUint16(28, true) & 16383,
      );
    if (text(12, 4) === "VP8L" && bytes[20] === 47) {
      const size = d.getUint32(21, true);
      return image(
        "image/webp",
        1 + (size & 16383),
        1 + ((size >>> 14) & 16383),
      );
    }
    return;
  }
  if (
    /\.woff2?$/i.test(path) &&
    bytes.length >= 48 &&
    bytes.length <= PRESENTATION_MEDIA_LIMITS.fontBytes &&
    ["wOFF", "wOF2"].includes(text(0, 4)) &&
    d.getUint32(8) === bytes.length &&
    d.getUint32(16) >= 12 &&
    d.getUint32(16) <= PRESENTATION_MEDIA_LIMITS.fontDecodedBytes &&
    d.getUint16(12) <= 256
  )
    return {
      mime: text(0, 4) === "wOF2" ? "font/woff2" : "font/woff",
      kind: "font",
      fontBytes: d.getUint32(16),
    };
  if (
    /\.(?:ttf|otf)$/i.test(path) &&
    bytes.length <= PRESENTATION_MEDIA_LIMITS.fontBytes &&
    (d.getUint32(0) === 0x00010000 || text(0, 4) === "OTTO")
  ) {
    const tables = d.getUint16(4);
    if (!tables || tables > 256 || 12 + tables * 16 > bytes.length) return;
    for (let i = 0; i < tables; i++)
      if (
        d.getUint32(12 + i * 16 + 8) + d.getUint32(12 + i * 16 + 12) >
        bytes.length
      )
        return;
    return {
      mime: text(0, 4) === "OTTO" ? "font/otf" : "font/ttf",
      kind: "font",
      fontBytes: bytes.length,
    };
  }
  if (
    /\.(?:wav|spx)$/i.test(path) &&
    text(0, 4) === "RIFF" &&
    text(8, 4) === "WAVE"
  )
    return { mime: "audio/wav", kind: "audio" };
  if (
    /\.mp3$/i.test(path) &&
    (text(0, 3) === "ID3" || (bytes[0] === 255 && (bytes[1] & 224) === 224))
  )
    return { mime: "audio/mpeg", kind: "audio" };
  if (
    /\.ogg$/i.test(path) &&
    bytes.length >= 27 &&
    text(0, 4) === "OggS" &&
    bytes[4] === 0
  )
    return { mime: "audio/ogg", kind: "audio" };
  if (
    /\.m4a$/i.test(path) &&
    text(4, 4) === "ftyp" &&
    d.getUint32(0) >= 12 &&
    d.getUint32(0) <= bytes.length
  )
    return { mime: "audio/mp4", kind: "audio" };
}
