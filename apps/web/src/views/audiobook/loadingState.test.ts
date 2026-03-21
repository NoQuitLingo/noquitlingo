import { describe, expect, it } from "vitest";

import { shouldShowAudiobookLoader } from "./loadingState";

describe("shouldShowAudiobookLoader", () => {
  it("shows loader on first load without bundle", () => {
    expect(shouldShowAudiobookLoader(true, false, false)).toBe(true);
  });

  it("keeps renderer visible during track switching", () => {
    expect(shouldShowAudiobookLoader(true, true, true)).toBe(false);
  });

  it("shows loader when switching to another book", () => {
    expect(shouldShowAudiobookLoader(true, true, false)).toBe(true);
  });

  it("hides loader when request is settled", () => {
    expect(shouldShowAudiobookLoader(false, false, false)).toBe(false);
  });
});
