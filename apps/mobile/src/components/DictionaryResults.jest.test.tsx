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

  it("renders Collins sense-level metadata and note examples", () => {
    render(
      <DictionaryResults
        word="simmer"
        source="Collins"
        entries={[
          {
            headword: "simmer",
            frequency: 2,
            audio_uk: { api_url: "/dict/resource?path=COLmp3/50560.mp3" },
            audio_us: { api_url: "/dict/resource?path=COLmp3/en_us_simmer.mp3" },
            senses: [
              {
                definition: "When you simmer food, you cook it gently.",
                part_of_speech: "V-ERG",
                domain: "COOKING",
                examples: [
                  {
                    text: "Turn the heat down.",
                    translation: "调小火。",
                    grammar_pattern: "VERB noun",
                  },
                ],
                synonyms: ["stew", "bubble"],
                note: "Simmer is also a noun.",
                note_examples: [{ text: "Give it a simmer.", translation: "炖一下。" }],
              },
            ],
          },
        ] as never[]}
      />,
    );

    expect(screen.getByText("Frequency 2/5")).toBeTruthy();
    expect(screen.getByText("UK audio")).toBeTruthy();
    expect(screen.getByText("US audio")).toBeTruthy();
    expect(screen.getByText("V-ERG")).toBeTruthy();
    expect(screen.getByText("COOKING")).toBeTruthy();
    expect(screen.getByText("VERB noun")).toBeTruthy();
    expect(screen.getByText("stew")).toBeTruthy();
    expect(screen.getByText("bubble")).toBeTruthy();
    expect(screen.getByText("Simmer is also a noun.")).toBeTruthy();
    expect(screen.getByText("Give it a simmer.")).toBeTruthy();
  });
});
