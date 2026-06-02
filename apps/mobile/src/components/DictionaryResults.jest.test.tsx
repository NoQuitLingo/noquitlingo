import React from "react";
import { render, screen } from "@testing-library/react-native";

import DictionaryResults from "./DictionaryResults";

jest.mock("lucide-react-native", () => ({
  ChevronDown: () => null,
  ChevronRight: () => null,
  Volume2: () => null,
}));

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

  it("renders dictionary entries", () => {
    render(<DictionaryResults word="much" source="LDOCE" entries={entries} />);

    expect(screen.getByText("much")).toBeTruthy();
    expect(screen.getByText("a large amount")).toBeTruthy();
  });

  it("renders Collins phrasal verbs when the API returns plain strings", () => {
    render(
      <DictionaryResults
        word="flies"
        source="Collins"
        entries={[
          {
            headword: "fly",
            senses: [],
            phrasal_verbs: ["fly at", "fly into"],
          },
        ] as never[]}
      />,
    );

    expect(screen.getByText("Phrasal Verbs")).toBeTruthy();
    expect(screen.getByText("fly at")).toBeTruthy();
    expect(screen.getByText("fly into")).toBeTruthy();
  });
});
