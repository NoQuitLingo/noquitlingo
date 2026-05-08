import React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: unknown) => styles },
  Text: "Text",
  TouchableOpacity: "TouchableOpacity",
  View: "View",
}));

vi.mock("lucide-react-native", () => ({
  ChevronDown: "ChevronDown",
  ChevronRight: "ChevronRight",
  Volume2: "Volume2",
}));

import DictionaryResults from "./DictionaryResults";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const entries = [
  {
    headword: "much",
    part_of_speech: "determiner",
    senses: [
      {
        definition: "a large amount",
        definition_cn: "很多",
        examples: [{ text: "There is much to do.", translation: "有很多事要做。" }],
      },
    ],
    collocations: [{ pattern: "much more", examples: [] }],
  },
];

describe("DictionaryResults rendering", () => {
  it("exports a memoized result tree for stable dictionary props", () => {
    expect(
      (DictionaryResults as unknown as { $$typeof?: symbol }).$$typeof,
    ).toBe(Symbol.for("react.memo"));
  });

  it("renders dictionary entries", async () => {
    let renderer: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderer = create(
        <DictionaryResults word="much" source="LDOCE" entries={entries} />,
      );
    });

    expect(renderer!.root.findByProps({ children: "much" })).toBeTruthy();
  });
});
