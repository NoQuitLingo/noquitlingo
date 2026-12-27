import { describe, expect, it } from "vitest";
import { prepareDictionaryDocument } from "./prepare";
import { decodeDictionaryInlineAsset } from "./inline";
import { validatePreparedDictionaryDocument } from "./policy";
import { dictionaryPresentationCsp } from "./page";
const assetBase =
  "noquitlingo-dictionary://assets/dictionary/viewer/capability/asset/";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
  "base64",
);

describe("embedded dictionary media", () => {
  it("serves deduplicated inline images and fonts only through scoped asset URLs", async () => {
    const font = Buffer.alloc(48);
    font.write("wOF2");
    font.writeUInt32BE(48, 8);
    font.writeUInt16BE(1, 12);
    font.writeUInt32BE(1024, 16);
    const image = `data:image/png;base64,${png.toString("base64")}`;
    const p = await prepareDictionaryDocument({
      assetBase,
      text: `<style>.badge{background:url('${image}')}@font-face{font-family:icons;src:url(data:font/woff2;base64,${font.toString("base64")})}</style><img src="${image}">`,
    });
    expect(p.assets).toHaveLength(2);
    expect(p.assets[0].data).toBe(png.toString("base64"));
    expect(p.assets[1].path).toMatch(/\.woff2$/);
    expect(p.html).not.toContain("data:");
    expect(p.css).not.toContain("data:");
    expect(p.css).toContain(assetBase + "a0");
    expect(p.css).toContain(assetBase + "a1");
    expect(p.warnings).not.toContain("assets-unavailable");
    expect(() => validatePreparedDictionaryDocument(p)).not.toThrow();
    expect(
      dictionaryPresentationCsp(assetBase, "x".repeat(43) + "="),
    ).not.toContain("data:");
    expect(decodeDictionaryInlineAsset(p.assets[0].data)).toEqual(
      Uint8Array.from(png),
    );
  });
  it("rejects active formats, MIME disguises, malformed and oversized inline bytes", async () => {
    for (const uri of [
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "data:text/html;base64,PHNjcmlwdD5ldmlsPC9zY3JpcHQ+",
      "data:image/png;base64,PHNjcmlwdD5ldmlsPC9zY3JpcHQ+",
      "data:image/png;base64,%%%",
      `data:image/png;base64,${"AAAA".repeat(100000)}`,
    ]) {
      const p = await prepareDictionaryDocument({
        assetBase,
        text: `<img src="${uri}">`,
      });
      expect(p.assets).toHaveLength(0);
      expect(p.html).not.toContain("data:");
      expect(p.warnings).toContain("assets-unavailable");
    }
    expect(() =>
      validatePreparedDictionaryDocument({
        version: "linked-html-3",
        html: "",
        css: "",
        links: [],
        warnings: [],
        assets: [{ id: "a0", path: "x.svg", data: png.toString("base64") }],
      }),
    ).toThrow();
  });
});
