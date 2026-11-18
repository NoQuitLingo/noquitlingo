import React from "react";
import { render } from "@testing-library/react-native";
import { NativeLookupProjectionHost } from "./NativeLookupProjectionHost";
import type { NativeLookupPresentation } from "./nativeLookupProjection";

const mockStart = jest.fn().mockReturnValue(() => undefined);
const mockSettings = {
  theme: "system",
  explanationLocale: "en-US",
  enabledDictionarySourceIds: [],
  enabledDictionarySourceSelectionExplicit: true,
};
jest.mock("./nativeLookupProjection", () => ({
  startNativeLookupProjection: (...args: unknown[]) => mockStart(...args),
}));
jest.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector: (state: typeof mockSettings) => unknown) =>
    selector(mockSettings),
}));
jest.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({
    locale: "en-US",
    t: (key: string) => key,
    formatter: { formatNumber: (value: number) => String(value) },
  }),
}));

it("publishes both real canonical palettes as native colors without failing app startup", () => {
  render(<NativeLookupProjectionHost />);
  const presentation = mockStart.mock.calls[0][0] as NativeLookupPresentation;
  // Independent expected tokens: generated RN status.error, not the nonexistent
  // errorFg alias accepted by the generated Record<string, string> type.
  expect(presentation.light.error).toBe("#c62828ff");
  expect(presentation.dark.error).toBe("#f87171ff");
  for (const palette of [presentation.light, presentation.dark])
    for (const value of Object.values(palette))
      expect(value).toMatch(/^#[0-9a-f]{8}$/i);
});
