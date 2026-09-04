import { describe, expect, it, vi } from "vitest";

import {
  UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
  readStoredUiLocalePreference,
  writeStoredUiLocalePreference,
} from "./preferenceStorage";

describe("UI locale bootstrap storage", () => {
  it("reads only supported preferences", () => {
    const storage = {
      getItem: vi.fn(() => "zh-CN"),
    };

    expect(readStoredUiLocalePreference(storage)).toBe("zh-CN");
    expect(storage.getItem).toHaveBeenCalledWith(
      UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
    );

    storage.getItem.mockReturnValue("zh-TW");
    expect(readStoredUiLocalePreference(storage)).toBe("zh-TW");

    storage.getItem.mockReturnValue("en-GB");
    expect(readStoredUiLocalePreference(storage)).toBe("system");
  });

  it("falls back when storage cannot be read", () => {
    expect(
      readStoredUiLocalePreference({
        getItem: () => {
          throw new Error("unavailable");
        },
      }),
    ).toBe("system");
  });

  it("normalizes before writing", () => {
    const setItem = vi.fn();

    expect(writeStoredUiLocalePreference({ setItem }, "en-US")).toBe("en-US");
    expect(setItem).toHaveBeenCalledWith(
      UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
      "en-US",
    );

    expect(writeStoredUiLocalePreference({ setItem }, "invalid")).toBe(
      "system",
    );
  });
});
