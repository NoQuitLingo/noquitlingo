import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import DictionaryResults from "./DictionaryResults";

describe("DictionaryResults", () => {
  it("renders Collins phrasal verbs when the API returns plain strings", () => {
    const html = renderToStaticMarkup(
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

    expect(html).toContain("Phrasal Verbs");
    expect(html).toContain("fly at");
    expect(html).toContain("fly into");
  });

  it("renders Collins sense-level metadata and note examples", () => {
    const html = renderToStaticMarkup(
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
                index: 1,
                definition: "When you simmer food, you cook it gently.",
                definition_cn: "用文火炖",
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

    expect(html).toContain("Frequency 2/5");
    expect(html).toContain("UK audio");
    expect(html).toContain("US audio");
    expect(html).toContain("V-ERG");
    expect(html).toContain("COOKING");
    expect(html).toContain("VERB noun");
    expect(html).toContain("stew");
    expect(html).toContain("Simmer is also a noun.");
    expect(html).toContain("Give it a simmer.");
  });
});
