import { describe, expect, it, vi } from "vitest";
import { prepareDictionaryDocument } from "./prepare";
import {
  dictionaryThemeCss,
  fragmentId,
  resolveDictionaryLogicalPath,
  validatePreparedDictionaryDocument,
} from "./policy";
const assetBase =
  "noquitlingo-dictionary://assets/presentation/capability/asset/";
const prepare = (text: string, extra = {}) =>
  prepareDictionaryDocument({ text, assetBase, ...extra });
describe("inert linked dictionary presentation", () => {
  it("removes scripts, events, forms, frames, meta/base and foreign namespaces before serialization", async () => {
    const p = await prepare(
      `<base href="https://remote.test/"><meta http-equiv="refresh" content="0;url=https://remote.test"><script>fetch('https://remote.test')</script><p onclick="evil()">US</p><iframe srcdoc="secret"></iframe><form action="https://remote.test"><input></form><svg><a xlink:href="javascript:evil()">x</a></svg><math><annotation-xml><script>evil()</script></annotation-xml></math><object data="file:///private">x</object><template><script>evil()</script></template>`,
    );
    expect(p.html).toBe("<p>US</p>");
    expect(p.warnings).toContain("active-content-removed");
  });
  it("resolves MDict relative file aliases inside the granted resource root, never as filesystem URLs", async () => {
    const p = await prepare(
      '<img src="file://COLImg/apple.jpg"><img src="file:///private.jpg"><img src="file://../private.jpg">',
    );
    expect(p.assets).toEqual([{ id: "a0", path: "COLImg/apple.jpg" }]);
    expect(p.html).toContain(assetBase + "a0");
    expect(p.html).not.toContain("file:");
  });
  it("retains logical image selector sizing after capability rewriting without trusting publisher metadata", async () => {
    const p = await prepare(
      '<style>img[src*="spkr_"]{max-height:1em}img[src*="spkr_g"]{max-height:.7em}</style><img src="img/spkr_r.png" data-ld-src="forged"><img src="img/spkr_g.png"><img src="file:///private.png" data-ld-src="img/spkr_r.png">',
    );
    expect(p.css).toContain('img[data-ld-src*="spkr_"]{max-height:1em}');
    expect(p.css).toContain('img[data-ld-src*="spkr_g"]{max-height:.7em}');
    expect(p.html).toContain(
      `src="${assetBase}a0" data-ld-src="img/spkr_r.png"`,
    );
    expect(p.html).toContain(
      `src="${assetBase}a1" data-ld-src="img/spkr_g.png"`,
    );
    expect(p.html).not.toMatch(/forged|file:/);
    expect(p.html.match(/data-ld-src=/g)).toHaveLength(2);
  });
  it("classifies missing imported styles as style fallback, not broken media", async () => {
    const p = await prepare(
      '<style>@import "missing.css";</style><p>Text</p>',
      {
        stylesheet: async () => undefined,
      },
    );
    expect(p.warnings).toContain("styles-limited");
    expect(p.warnings).not.toContain("assets-unavailable");
  });
  it("does not emulate publisher controls with dictionary-specific DOM conversions", async () => {
    const p = await prepare(
      '<div class="collins_en_cn example"><div class="caption" onclick="publisherToggle()">Definition<span class="def_cn">Translation</span></div><ul><li><p>Example</p><p><span class="chinese-text">Translation</span></p></li></ul></div>',
    );
    expect(p.html).toContain('<div class="caption">');
    expect(p.html).not.toMatch(
      /details|summary|onclick|ld-example|ld-definition/,
    );
    expect(p.css).not.toContain("ld-disclosure");
    // Runtime hosts, not static dictionary-specific conversions, own scripts.
  });
  it("preserves structure and escapes text without executing markup", async () => {
    const p = await prepare(
      `<h2>US</h2><p>&lt;script&gt; &amp; phonetics <span class="phonetic">ə</span></p><table><tr><td colspan="2">definition</td></tr></table>`,
    );
    expect(p.html).toContain("&lt;script&gt;");
    expect(p.html).toContain('class="phonetic"');
    expect(p.html).toContain('colspan="2"');
  });
  it("rewrites same-source assets, srcset, entry/audio links and fragments into bounded capabilities", async () => {
    const p = await prepare(
      `<p id="target">US</p><a href="#target">fragment</a><a href="entry://us">entry</a><a href="sound://sound\\voice.wav">voice</a><img src="\\Images\\US.PNG" srcset="small.png 1x, big.png 2x"><audio src="sound/voice.wav" autoplay></audio>`,
    );
    expect(p.assets.map((a) => a.path)).toEqual([
      "sound/voice.wav",
      "Images/US.PNG",
      "small.png",
      "big.png",
    ]);
    expect(p.html).toContain(`href="#${fragmentId("target")}"`);
    expect(p.html).not.toContain("entry://");
    expect(p.html).not.toContain("sound://");
    expect(p.html).not.toContain("autoplay");
    expect(p.html).toContain(assetBase + "a1");
    expect(p.links).toEqual([
      { id: "l0", kind: "entry", word: "us" },
      { id: "l1", kind: "audio", assetId: "a0" },
      { id: "l2", kind: "audio", assetId: "a0" },
    ]);
  });
  it("makes external links inert and rejects arbitrary launcher schemes", async () => {
    const p = await prepare(
      `<a target="_blank" href="https://example.org/article">external</a><a href="intent://bad">bad</a><a href="javascript:evil()">bad</a><a href="file:///private">bad</a><a href="data:text/html,bad">bad</a>`,
    );
    expect(p.links).toEqual([
      { id: "l0", kind: "external", url: "https://example.org/article" },
    ]);
    expect(p.html).not.toMatch(/target=|intent:|javascript:|file:|data:/);
  });
  it.each([
    "https://remote.test/image.png",
    "//remote.test/x.png",
    "file:///private.png",
    "content://provider/x.png",
    "C:\\private.png",
    "../../private.png",
    "%2e%2e/%2e%2e/private.png",
    "%00x.png",
    "data:image/svg+xml,bad",
  ])("blocks unauthorized image path %s", async (path) => {
    const p = await prepare(`<img src="${path}" srcset="${path} 1x">`);
    expect(p.html).not.toContain('src="');
    expect(p.assets).toHaveLength(0);
  });
  it("AST-filters CSS, including escaped schemes, custom-property URLs and active functions", async () => {
    const p = await prepare(
      `<style>@import "https://remote.test/evil.css"; .a {color:red;background:url(https://remote.test/x);width:expression(evil());behavior:url(x.htc);--hidden:url(https://remote.test/y)}#target{font-style:italic}</style><p id="target" style="background-image:url(\\68 ttps://remote.test/x); color:blue" class="a">US</p>`,
    );
    expect(p.css).not.toMatch(/remote|expression|behavior/);
    expect(p.css).toContain("color:var(--ld-source-foreground,red)");
    expect(p.css).toContain("#" + fragmentId("target"));
    expect(p.html).toContain('style="color:var(--ld-source-foreground,blue)"');
    expect(p.warnings).toContain("styles-limited");
  });
  it("keeps source colors as host-selectable fallbacks, even inline important colors", async () => {
    const p = await prepare(
      '<style>#target{color:#000!important;background:#fff}.icon{font-family:Phonetic!important;background-image:url(icon.png)}</style><a href="entry://apple"><span id="target" style="color:green!important;background-color:white">apple</span></a><span class="icon">ə</span><style>:root{--ld-source-foreground:blue;--ld-source-background:red}</style>',
    );
    expect(p.version).toBe("linked-html-3");
    expect(p.css).toContain("color:var(--ld-source-foreground,#000)!important");
    expect(p.css).toContain("background:var(--ld-source-background,#fff)");
    expect(p.html).toContain(
      "color:var(--ld-source-foreground,green)!important",
    );
    expect(p.html).toContain(
      "background-color:var(--ld-source-background,white)",
    );
    expect(p.css).toContain("font-family:Phonetic!important");
    expect(p.css).toContain(`background-image:url(${assetBase}a0)`);
    expect(p.css).not.toMatch(/--ld-source-(?:foreground|background):/);
    expect(p.warnings).toContain("styles-limited");
  });
  it("resolves CSS-relative font/images and stops import cycles", async () => {
    const sheet = vi.fn(
      async (path: string) =>
        ({
          "styles/main.css":
            '@import "other.css";@font-face{font-family:Phonetic;src:url(../fonts/ipa.woff2) format("woff2")}p{background-image:url(../images/x.png)}',
          "styles/other.css": '@import "main.css";p{font-family:Phonetic}',
        })[path],
    );
    const p = await prepare("<p>US</p>", {
      stylesheets: ["styles/main.css"],
      stylesheet: sheet,
    });
    expect(p.assets.map((a) => a.path)).toEqual([
      "fonts/ipa.woff2",
      "images/x.png",
    ]);
    expect(p.css).toContain("@font-face");
    expect(p.css).not.toContain("@import");
    expect(sheet).toHaveBeenCalledTimes(2);
    expect(p.warnings).toContain("styles-limited");
  });
  it("parses and emits a linked adjacent stylesheet only once within the byte budget", async () => {
    const sheet = vi.fn(
      async () => "/*" + " ".repeat(150_000) + "*/.entry{color:red}",
    );
    const p = await prepare(
      '<link rel="stylesheet" href="main.css"><link rel="stylesheet" href="main.css"><p class="entry">US</p>',
      {
        stylesheets: ["main.css"],
        stylesheet: sheet,
      },
    );
    expect(sheet).toHaveBeenCalledTimes(1);
    expect(p.css.match(/\.entry\{/g)).toHaveLength(1);
    expect(p.warnings).not.toContain("assets-unavailable");
  });
  it("admits a bounded stylesheet with realistic selector density, not unbounded CSS", async () => {
    const rules = Array.from(
      { length: 2000 },
      (_, i) => `.sense${i} span{color:red;margin:1px}`,
    ).join("");
    const p = await prepare("<p>US</p>", {
      stylesheets: ["main.css"],
      stylesheet: async () => rules,
    });
    expect(p.css).toContain(".sense1999 span");
    await expect(
      prepare("<p>US</p>", {
        stylesheets: ["main.css"],
        stylesheet: async () => rules.repeat(3),
      }),
    ).rejects.toMatchObject({ code: "limit-exceeded" });
  });
  it("bounds import depth and total decoded stylesheet bytes", async () => {
    const sheet = vi.fn(
      async (path: string) =>
        `@import "${Number(path.split(".")[0]) + 1}.css";p{color:red}`,
    );
    const p = await prepare("<p>US</p>", {
      stylesheets: ["0.css"],
      stylesheet: sheet,
    });
    expect(sheet.mock.calls.length).toBeLessThanOrEqual(4);
    expect(p.warnings).toContain("styles-limited");
    await expect(
      prepare("<p>US</p>", {
        stylesheets: ["big.css"],
        stylesheet: async () => " ".repeat(256 * 1024 + 1),
      }),
    ).rejects.toMatchObject({ code: "limit-exceeded" });
  });
  it("prevents source IDs/names from clobbering the trusted host", async () => {
    const p = await prepare(
      '<p id="ld-theme" name="parent">US</p><img id="location" name="document" src="x.png">',
    );
    expect(p.html).toContain(`id="${fragmentId("ld-theme")}"`);
    expect(p.html).not.toContain("name=");
  });
  it("rejects unsafe structural work but preserves definitions beyond optional asset/link ceilings with explicit feedback", async () => {
    await expect(
      prepare("<div>".repeat(65) + "US" + "</div>".repeat(65)),
    ).rejects.toMatchObject({ code: "limit-exceeded" });
    await expect(prepare("<p>x</p>".repeat(20_001))).rejects.toMatchObject({
      code: "limit-exceeded",
    });
    await expect(
      prepare(
        "<p " +
          Array.from({ length: 25 }, (_, i) => `data-${i}="x"`).join(" ") +
          ">x</p>",
      ),
    ).rejects.toMatchObject({ code: "limit-exceeded" });
    const media = await prepare(
      Array.from(
        { length: 129 },
        (_, i) => `<img src="${i}.png" alt="illustration ${i}">`,
      ).join("") + "<p>Full definition</p>",
    );
    expect(media.assets).toHaveLength(128);
    expect(media.html).toContain("Full definition");
    expect(media.html).toContain('alt="illustration 128"');
    expect(media.warnings).toContain("assets-unavailable");
    const links = await prepare(
      Array.from(
        { length: 129 },
        (_, i) => `<a href="entry://${i}">term ${i}</a>`,
      ).join(""),
    );
    expect(links.links).toHaveLength(128);
    expect(links.html).toContain("<a>term 128</a>");
    expect(links.warnings).toContain("assets-unavailable");
    expect(() => validatePreparedDictionaryDocument(media)).not.toThrow();
    expect(() => validatePreparedDictionaryDocument(links)).not.toThrow();
  });
  it("validates closed prepared-data schemas at the privileged boundary", async () => {
    const p = await prepare('<img src="x.png">');
    expect(() => validatePreparedDictionaryDocument(p)).not.toThrow();
    expect(() =>
      validatePreparedDictionaryDocument({ ...p, path: "/private" }),
    ).toThrow();
    expect(() =>
      validatePreparedDictionaryDocument({
        ...p,
        assets: [{ id: "a0", path: "../private" }],
      }),
    ).toThrow();
    expect(() =>
      validatePreparedDictionaryDocument({
        ...p,
        links: [{ id: "l0", kind: "audio", assetId: "other" }],
      }),
    ).toThrow();
  });
  it("supports bounded relative traversal only within logical resource scope", () => {
    expect(
      resolveDictionaryLogicalPath("../font.woff2", "styles/main.css"),
    ).toBe("font.woff2");
    expect(
      resolveDictionaryLogicalPath("../../font.woff2", "styles/main.css"),
    ).toBeUndefined();
    expect(resolveDictionaryLogicalPath("\\Images\\X.PNG")).toBe(
      "Images/X.PNG",
    );
  });
  it("fences CSS recursion before recursive parser/walker allocation", async () => {
    await expect(
      prepare(
        "<style>" +
          "@media all{".repeat(2000) +
          "p{color:red}" +
          "}".repeat(2000) +
          "</style>",
      ),
    ).rejects.toMatchObject({ code: "limit-exceeded" });
    const p = await prepare(
      '<style>p{content:"((((((((((((((((((((";color:red}p{font-size:100000000px}</style>',
    );
    expect(p.css).toContain("color:var(--ld-source-foreground,red)");
    expect(p.css).not.toContain("100000000");
  });
  it("decodes URL filenames once and preserves literal percent/hash/question characters", async () => {
    const p = await prepare(
      '<img src="a%23b.png"><img src="a%2520b.png"><img src="a%3Fb.png">',
    );
    expect(p.assets.map((a) => a.path)).toEqual([
      "a#b.png",
      "a%20b.png",
      "a?b.png",
    ]);
    expect(() => validatePreparedDictionaryDocument(p)).not.toThrow();
  });
  it("uses collision-free fragment IDs and decodes CSS identifier escapes", async () => {
    const p = await prepare(
      '<style>#a\\.b{color:red}</style><p id="a.b">x</p><p id=" ">one</p><p id="_20">two</p>',
    );
    expect(fragmentId(" ")).not.toBe(fragmentId("_20"));
    expect(p.css).toContain("#" + fragmentId("a.b"));
    expect(p.html).toContain(`id="${fragmentId("a.b")}"`);
  });
  it("marks HTML-linked stylesheet roots active with the same depth/cycle budget", async () => {
    const sheet = vi.fn(async () => '@import "a.css";p{color:red}');
    const p = await prepare(
      '<link rel="alternate stylesheet" href="a.css"><p>US</p>',
      { stylesheet: sheet },
    );
    expect(sheet).toHaveBeenCalledTimes(1);
    expect(
      p.css.match(/color:var\(--ld-source-foreground,red\)/g),
    ).toHaveLength(1);
    expect(p.warnings).toContain("styles-limited");
  });
  it("rejects invalid srcset descriptors before allocating assets", async () => {
    const p = await prepare(
      '<img srcset="' +
        Array.from({ length: 129 }, (_, i) => `${i}.png invalid`).join(",") +
        '"><img srcset="zero.png 0w, fractional.png 1.5w, ok.png 2x">',
    );
    expect(p.assets.map((a) => a.path)).toEqual(["ok.png"]);
    expect(p.html).not.toMatch(/zero|fractional|invalid/);
  });
  it("resolves document-relative image/audio/stylesheet and inline CSS paths", async () => {
    const sheet = vi.fn(async () => "p{color:red}");
    const p = await prepare(
      '<img src="../images/x.png"><a href="sound://../voice.wav">voice</a><link rel="stylesheet" href="../style.css"><p style="background:url(../bg.png)">US</p>',
      { documentPath: "entries/item.html", stylesheet: sheet },
    );
    expect(p.assets.map((a) => a.path)).toEqual([
      "images/x.png",
      "voice.wav",
      "bg.png",
    ]);
    expect(sheet).toHaveBeenCalledWith("style.css");
  });
  it("injects resolved theme values without universally overriding icon fonts", () => {
    const theme = {
      background: "#ffffff",
      foreground: "#111111",
      link: "#222222",
      border: "#333333",
      fontFamily: "Arial, sans-serif",
      fontSize: 16,
      lineHeight: 1.5,
      colorScheme: "light" as const,
    };
    expect(dictionaryThemeCss(theme)).toContain("--ld-bg:#ffffff");
    expect(dictionaryThemeCss(theme)).not.toContain("*{");
    expect(dictionaryThemeCss(theme)).toContain(
      "--ld-source-foreground:var(--ld-fg)",
    );
    expect(dictionaryThemeCss(theme)).toContain(
      "a{--ld-source-foreground:var(--ld-link)",
    );
    expect(dictionaryThemeCss(theme, true)).not.toContain("--ld-source-");
    expect(dictionaryThemeCss(theme, true)).not.toContain(
      "color:var(--ld-fg)!important",
    );
    expect(() =>
      dictionaryThemeCss({ ...theme, background: "red;}</style>" }),
    ).toThrow();
  });
});
