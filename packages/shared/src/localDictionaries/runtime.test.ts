import { describe, it, expect } from "vitest";
import { dictionaryRuntimeDocument } from "./runtimeDocument";
import { validateDictionaryRuntimeRequest } from "./runtime";

describe("publisher runtime compatibility boundary", () => {
  it("retains publisher behavior and ordinary URL attributes, adapts only format aliases", () => {
    const html = `<!doctype html><head><link rel="stylesheet" href="style.css"><script src="settings.ini"></script></head><body><img src="speaker.png"><img src="../audio/green.svg"><img src="file://COLImg/a.png"><a href="entry://US">US</a><a href="sound://audio/test.wav">audio</a><button onclick="show()">Expand</button><script>function show(){ document.body.dataset.shown="yes"; }</script></body>`;
    const result = dictionaryRuntimeDocument(
      html,
      "A",
      ["style.css"],
      "/__actions_test/",
    );
    for (const preserved of [
      `src="speaker.png"`,
      `src="../audio/green.svg"`,
      `<script src="settings.ini"></script>`,
      `onclick="show()"`,
      `function show(){ document.body.dataset.shown="yes"; }`,
    ])
      expect(result).toContain(preserved);
    expect(result).toContain(`src="/A/COLImg/a.png"`);
    expect(result).toContain(`href="/__actions_test/entry/US"`);
    expect(result).toContain(`href="/__actions_test/sound/audio%2Ftest.wav"`);
    expect(result.match(/href="style.css"/g)).toHaveLength(1);
    expect(result.startsWith("<!doctype html>")).toBe(true);
    expect(
      dictionaryRuntimeDocument(
        "<!doctype html><p>text</p>",
        "",
        [],
        "/__actions_test/",
      ).startsWith("<!doctype html>"),
    ).toBe(true);
  });
  it("closes the trusted runtime request shape and bounds native view geometry", () => {
    const layout = {
      operation: "layout",
      viewId: "test",
      bounds: { x: 0, y: 40, width: 300, height: 400 },
    };
    expect(validateDictionaryRuntimeRequest(layout)).toEqual(layout);
    expect(() =>
      validateDictionaryRuntimeRequest({ ...layout, url: "file:///private" }),
    ).toThrow();
    expect(() =>
      validateDictionaryRuntimeRequest({
        ...layout,
        bounds: { ...layout.bounds, width: Infinity },
      }),
    ).toThrow();
    expect(() =>
      validateDictionaryRuntimeRequest({
        ...layout,
        bounds: { ...layout.bounds, x: -1 },
      }),
    ).toThrow();
    expect(() =>
      dictionaryRuntimeDocument("<p>x</p>", "", [], "https://external/"),
    ).toThrow();
  });
});
