import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createDictionaryPage,
  dictionaryPresentationCsp,
  presentationAssetBase,
  validateDictionaryViewerEvent,
} from "./page";
import { prepareDictionaryDocument } from "./prepare";
import { validateLocalDictionaryRequest } from "../validation";
const capability = "x".repeat(43);
const session = {
  presentationId: "presentation",
  capability,
  assetBase: presentationAssetBase("desktop", "presentation", capability),
};
const bridge = readFileSync(new URL("./bridge.js", import.meta.url), "utf8");
const bridgeHash = createHash("sha256").update(bridge).digest("base64");
const theme = {
  background: "#fff",
  foreground: "#111",
  link: "#222",
  border: "#333",
  fontFamily: "Arial, sans-serif",
  fontSize: 16,
  lineHeight: 1.5,
  colorScheme: "light" as const,
};
describe("trusted page envelope and closed bridge", () => {
  it("limits CSP to this asset path and exactly packaged app-authored script bytes", () => {
    const csp = dictionaryPresentationCsp(session.assetBase, bridgeHash);
    expect(csp).toContain(`script-src 'sha256-${bridgeHash}'`);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain(`font-src ${session.assetBase}`);
    expect(() =>
      dictionaryPresentationCsp("https://remote.test/", bridgeHash),
    ).toThrow();
    expect(() =>
      dictionaryPresentationCsp(session.assetBase, "bad'; connect-src *"),
    ).toThrow();
  });
  it("escapes stylesheet raw-text terminators and emits one trusted bridge, with LTR content", async () => {
    const prepared = await prepareDictionaryDocument({
      text: "<p>US</p>",
      assetBase: session.assetBase,
    });
    prepared.css = 'p{content:"</style><script>evil()</script>"}';
    const page = createDictionaryPage({
      session,
      prepared,
      theme,
      preserveColors: false,
      bridge,
      bridgeHash,
    });
    expect(page).not.toContain("</style><script>evil");
    expect(page.match(/<script\b/g)).toHaveLength(1);
    expect(page).toContain('dir="ltr"');
    expect(page).toContain("--ld-bg:#fff");
    const original = createDictionaryPage({
      session,
      prepared,
      theme,
      preserveColors: true,
      bridge,
      bridgeHash,
    });
    expect(original.indexOf('id="ld-theme"')).toBeLessThan(
      original.indexOf("<style>p{"),
    );
  });
  it("authenticates identity, capability, exact event fields and bounded values", () => {
    const message = {
      type: "action",
      presentationId: session.presentationId,
      capability,
      value: "l0",
    };
    expect(validateDictionaryViewerEvent(message, session)).toEqual(message);
    for (const patch of [
      { capability: "other" },
      { type: "open-file" },
      { value: "file:///private" },
      { extra: true },
    ])
      expect(
        validateDictionaryViewerEvent({ ...message, ...patch }, session),
      ).toBeUndefined();
    expect(
      validateDictionaryViewerEvent(
        { ...message, type: "scroll", value: Infinity },
        session,
      ),
    ).toBeUndefined();
    expect(
      validateDictionaryViewerEvent(
        { ...message, type: "scroll", value: -1 },
        session,
      ),
    ).toBeUndefined();
  });
  it("validates presentation requests without introducing a binary/file-read API", () => {
    expect(() =>
      validateLocalDictionaryRequest({
        operation: "presentation-stylesheet",
        presentationId: session.presentationId,
        capability,
        path: "style.css",
        requestId: "request",
      }),
    ).not.toThrow();
    for (const path of ["../private.css", "file:///private.css", "image.png"])
      expect(() =>
        validateLocalDictionaryRequest({
          operation: "presentation-stylesheet",
          presentationId: session.presentationId,
          capability,
          path,
          requestId: "request",
        }),
      ).toThrow();
    expect(() =>
      validateLocalDictionaryRequest({
        operation: "presentation-close",
        presentationId: session.presentationId,
        capability,
        path: "/private",
      }),
    ).toThrow();
    expect(() =>
      validateLocalDictionaryRequest({
        operation: "presentation-theme",
        presentationId: session.presentationId,
        capability,
        theme: { ...theme, url: "https://remote.test" },
      }),
    ).toThrow();
  });
});
