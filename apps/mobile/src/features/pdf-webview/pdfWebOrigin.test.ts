import { describe, expect, it } from "vitest";
import type { PdfReaderSession } from "@noquitlingo/shared/pdf-reader";
import { pdfReaderBaseUrl, pdfReaderDocumentGuard } from "./pdfWebOrigin";

const session: PdfReaderSession = {
  version: 1,
  id: "native-pdf-test-session-0001",
  baseUrl: "https://native.test/self-hosted",
  scope: '["https://native.test/self-hosted","profile-1"]',
  sourceId: "pdf:book?part#1:0",
  displayUntil: 2_000_000_000_000,
};

describe("packaged PDF document", () => {
  it("keeps the session route on the API origin without exposing account or lifetime data", () => {
    expect(pdfReaderBaseUrl(session, "book?part#1")).toBe(
      "https://native.test/mobile-pdf/book%3Fpart%231",
    );
    expect(pdfReaderBaseUrl(session, "another")).toBe("");
    expect(pdfReaderBaseUrl({ ...session, sourceId: "pdf:..:0" }, "..")).toBe(
      "",
    );
  });

  it("requires the local document's marker as well as its exact top-level URL", () => {
    const guarded = new Function(
      "window",
      "document",
      "location",
      `return ${pdfReaderDocumentGuard(session)}`,
    );
    const url = pdfReaderBaseUrl(session, "book?part#1");
    const win = {} as { top?: object };
    win.top = win;
    const allowed = (href: string, pdfHost?: string) =>
      guarded(
        win,
        { getElementById: () => ({ dataset: { pdfHost } }) },
        { href },
      );
    expect(allowed(url, session.id)).toBe(true);
    expect(allowed(url)).toBe(false);
    expect(allowed(url, "previous-lifetime")).toBe(false);
    expect(allowed(`${url}?query=1`, session.id)).toBe(false);
    expect(allowed("https://web.test/mobile-pdf/book", session.id)).toBe(false);
    win.top = {};
    expect(allowed(url, session.id)).toBe(false);
  });
});
