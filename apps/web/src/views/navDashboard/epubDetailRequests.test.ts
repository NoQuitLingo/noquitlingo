import { describe, expect, it } from "vitest";

import { reserveEpubDetailRequest } from "./epubDetailRequests";

describe("reserveEpubDetailRequest", () => {
  it("does not reserve another request when detail is already loaded or pending", () => {
    const pending = new Set<string>();
    const details = {
      loaded: { loading: false },
    };

    expect(reserveEpubDetailRequest("book", details, pending)).toBe(true);
    expect(pending.has("book")).toBe(true);
    expect(reserveEpubDetailRequest("book", details, pending)).toBe(false);
    expect(reserveEpubDetailRequest("loaded", details, pending)).toBe(false);
  });
});
