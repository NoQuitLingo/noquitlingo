import { describe, expect, it } from "vitest";
import { dictionaryMediaInfo } from "./media";
const png = (width = 1, height = 1) => {
  const b = new Uint8Array(33);
  const d = new DataView(b.buffer);
  b.set([137, 80, 78, 71, 13, 10, 26, 10]);
  d.setUint32(8, 13);
  b.set([73, 72, 68, 82], 12);
  d.setUint32(16, width);
  d.setUint32(20, height);
  return b;
};
describe("native-host media admission parity fixtures", () => {
  it("accepts bounded raster headers, not HTML/SVG/disguised paths or huge dimensions", () => {
    expect(dictionaryMediaInfo("img.png", png())).toEqual({
      mime: "image/png",
      kind: "image",
      pixels: 1,
    });
    expect(dictionaryMediaInfo("img.png", png(50000, 50000))).toBeUndefined();
    expect(dictionaryMediaInfo("img.html", png())).toBeUndefined();
    expect(
      dictionaryMediaInfo(
        "img.svg",
        new TextEncoder().encode("<svg><script>evil()</script></svg>"),
      ),
    ).toBeUndefined();
    expect(
      dictionaryMediaInfo(
        "img.png",
        new TextEncoder().encode("<html>not an image</html>"),
      ),
    ).toBeUndefined();
  });
  it("allows wider illustrations without increasing per-frame pixel memory", () => {
    for (const [width, height] of [
      [2168, 1760],
      [4096, 1024],
      [2048, 2048],
    ]) {
      expect(
        dictionaryMediaInfo("image.png", png(width, height)),
      ).toMatchObject({
        kind: "image",
        pixels: width * height,
      });
    }
    for (const [width, height] of [
      [4097, 1],
      [1, 4097],
      [4096, 1025],
      [0, 1],
    ]) {
      expect(
        dictionaryMediaInfo("image.png", png(width, height)),
      ).toBeUndefined();
    }
    const jpeg = new Uint8Array([
      255, 216, 255, 192, 0, 8, 8, 6, 224, 8, 120, 1, 255, 217,
    ]);
    expect(dictionaryMediaInfo("fullsize/fruit_comp.jpg", jpeg)).toEqual({
      mime: "image/jpeg",
      kind: "image",
      pixels: 2168 * 1760,
    });
  });
  it("bounds font directory tables and decompressed SFNT size", () => {
    const b = new Uint8Array(48);
    const d = new DataView(b.buffer);
    b.set([119, 79, 70, 50]);
    d.setUint32(8, b.length);
    d.setUint16(12, 1);
    d.setUint32(16, 1024);
    expect(dictionaryMediaInfo("ipa.woff2", b)).toMatchObject({
      mime: "font/woff2",
      fontBytes: 1024,
    });
    d.setUint32(16, 500 * 1024 * 1024);
    expect(dictionaryMediaInfo("ipa.woff2", b)).toBeUndefined();
    const ttf = new Uint8Array(28);
    const t = new DataView(ttf.buffer);
    t.setUint32(0, 0x00010000);
    t.setUint16(4, 1);
    t.setUint32(20, 28);
    t.setUint32(24, 100);
    expect(dictionaryMediaInfo("ipa.ttf", ttf)).toBeUndefined();
  });
  it("admits validated local audio containers only, with no TTS fallback", () => {
    const b = new Uint8Array(44);
    b.set(new TextEncoder().encode("RIFF"));
    b.set(new TextEncoder().encode("WAVE"), 8);
    expect(dictionaryMediaInfo("voice.wav", b)).toEqual({
      mime: "audio/wav",
      kind: "audio",
    });
    // Native hosts convert scoped Speex bytes before media admission/serving.
    expect(dictionaryMediaInfo("voice.spx", b)).toEqual({
      mime: "audio/wav",
      kind: "audio",
    });
    expect(dictionaryMediaInfo("voice.mp3", b)).toBeUndefined();
    expect(
      dictionaryMediaInfo("voice.wav", new Uint8Array(9 * 1024 * 1024)),
    ).toBeUndefined();
  });
});
