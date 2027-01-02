import { describe, expect, it } from "vitest";

import { toDictionaryDisplayEntry } from "./dictionaryDisplay";

describe("dictionary display adapter", () => {
  it.each([
    ["free_ecdict", "glasses", "glass", "s3"],
    ["free_ecdict_zh", "children", "child", "s"],
  ])(
    "filters false plurals and exchange codes in cached %s entries",
    (source_id, word, lemma, relation) => {
      const entry = toDictionaryDisplayEntry({
        source_id,
        word,
        forms: [
          { label: "exchange relation", form: relation, tags: ["1"] },
          { label: "lemma", form: lemma, tags: ["0"] },
          { label: "plural", form: word + "s", tags: ["s"] },
        ],
      });
      expect(entry?.inflections).toEqual([
        { form: lemma, label: "lemma", tags: [] },
      ]);
    },
  );

  it.each([
    ["economics", "", false],
    ["stepchildren", "stepchild", false],
    ["stamen", "staman", true],
    ["GPS", "", true],
  ])(
    "checks the headword and lemma, not just relation codes: %s",
    (word, lemma, keep) => {
      const entry = toDictionaryDisplayEntry({
        source_id: "free_ecdict",
        word,
        forms: [
          ...(lemma ? [{ label: "lemma", form: lemma }] : []),
          ...(word === "stamen"
            ? [{ label: "exchange relation", form: "s" }]
            : []),
          { label: "plural", form: word + "s" },
        ],
      });
      expect(entry?.inflections).toHaveLength(
        Number(Boolean(lemma)) + Number(keep),
      );
    },
  );

  it("keeps only the descriptive copy of a duplicate but preserves code-only spellings", () => {
    const entry = toDictionaryDisplayEntry({
      source_id: "free_ecdict",
      word: "purple",
      forms: [
        { label: "f", form: "purples", tags: ["f"] },
        { label: "plural", form: "purples", tags: ["s"] },
        { label: "b", form: "purpler", tags: ["b"] },
      ],
    });
    expect(entry?.inflections).toEqual([
      { label: "plural", form: "purples", tags: [] },
      { form: "purpler", tags: [] },
    ]);
  });

  it("preserves real plurals of ECDICT nouns ending in s", () => {
    const entry = toDictionaryDisplayEntry({
      source_id: "free_ecdict",
      word: "glass",
      forms: [{ label: "plural", form: "glasses", tags: ["s"] }],
    });
    expect(entry?.inflections).toEqual([
      { label: "plural", form: "glasses", tags: [] },
    ]);
  });

  it("renders runtime translations as visible definitions when no senses exist", () => {
    const entry = toDictionaryDisplayEntry({
      source_id: "free_ecdict",
      word: "karezza",
      headword: "karezza",
      translations: [{ text: "translation-only gloss", language: "en" }],
      forms: [{ form: "karezza", label: "headword" }],
    });

    expect(entry?.senses).toHaveLength(1);
    expect(entry?.senses[0]?.definition).toBe("translation-only gloss");
    expect(entry?.translations).toEqual(["translation-only gloss"]);
    expect(entry?.inflections).toEqual([
      { form: "karezza", label: "headword", tags: [], audio: undefined },
    ]);
  });

  it("preserves runtime links, assets, related terms, phrases, and sense metadata", () => {
    const entry = toDictionaryDisplayEntry({
      source_id: "free_wiktextract_en",
      word: "humanities",
      headword: "humanities",
      pronunciations: [
        {
          value: "hyoo-MAN-i-teez",
          region: "uk",
          audio: { api_url: "/assets/humanities-uk.ogg" },
        },
      ],
      senses: [
        {
          index: 1,
          part_of_speech: "noun",
          definitions: [{ text: "The study of culture and human society." }],
          examples: [
            {
              text: "She studied humanities.",
              audio: { api_url: "/assets/humanities-example.mp3" },
              metadata: { grammar_pattern: "study + noun" },
            },
          ],
          labels: ["plural-only"],
          metadata: { domain: "education", note: "Usually plural." },
          related_terms: [
            {
              term: "liberal arts",
              relation: "synonym",
              definition: "A related field.",
            },
            { term: "science", relation: "antonym" },
          ],
          collocations: [
            {
              phrase: "digital humanities",
              type: "collocation",
              definitions: [{ text: "Computing applied to humanities." }],
            },
          ],
        },
      ],
      links: [
        {
          type: "entry",
          relation: "form_of",
          target: "humanity",
          label: "plural of humanity",
        },
      ],
      assets: [
        {
          type: "image",
          role: "illustration",
          api_url: "/assets/humanities.png",
          caption: "Humanities diagram",
        },
        {
          type: "audio",
          role: "pronunciation",
          api_url: "/assets/humanities.mp3",
          caption: "Humanities audio",
          media_type: "audio/mpeg",
        },
      ],
      idioms: [
        {
          phrase: "the milk of human kindness",
          type: "idiom",
          definitions: [{ text: "Natural compassion." }],
        },
      ],
      related_terms: [{ term: "arts", relation: "related" }],
    });

    expect(entry?.pronunciation_uk).toBe("hyoo-MAN-i-teez");
    expect(entry?.audio[0]?.api_url).toBe("/assets/humanities-uk.ogg");
    expect(entry?.audio).toHaveLength(1);
    expect(entry?.senses[0]?.domain).toBe("education");
    expect(entry?.senses[0]?.note).toBe("Usually plural.");
    expect(entry?.senses[0]?.examples[0]?.grammar_pattern).toBe("study + noun");
    expect(entry?.senses[0]?.examples[0]?.audio?.api_url).toBe(
      "/assets/humanities-example.mp3",
    );
    expect(entry?.senses[0]?.synonyms).toEqual(["liberal arts"]);
    expect(entry?.senses[0]?.related_terms.map((term) => term.term)).toEqual([
      "liberal arts",
      "science",
    ]);
    expect(entry?.collocations[0]?.phrase).toBe("digital humanities");
    expect(entry?.links[0]?.target).toBe("humanity");
    expect(entry?.assets[0]?.caption).toBe("Humanities diagram");
    expect(entry?.assets[1]?.caption).toBe("Humanities audio");
    expect(entry?.idioms[0]?.phrase).toBe("the milk of human kindness");
    expect(entry?.related_terms[0]?.term).toBe("arts");
  });

  it("preserves structured sense notes and their translations", () => {
    const entry = toDictionaryDisplayEntry(
      {
        source_id: "local_collins",
        word: "paranoid",
        headword: "paranoid",
        senses: [
          {
            index: 2,
            definitions: [{ text: "Suffering from paranoia." }],
            note: {
              text: "A paranoid is someone who is paranoid.",
              translations: [
                { text: "偏执狂患者；妄想症患者", language: "zh" },
              ],
              examples: [
                {
                  text: "He was described as a paranoid.",
                  translations: [
                    { text: "他被描述为妄想症患者。", language: "zh" },
                  ],
                },
              ],
            },
          },
        ],
      },
      "zh-CN",
    );

    expect(entry?.senses[0]?.note).toBe(
      "A paranoid is someone who is paranoid.",
    );
    expect(entry?.senses[0]?.note_translation).toBe("偏执狂患者；妄想症患者");
    expect(entry?.senses[0]?.note_examples).toEqual([
      {
        text: "He was described as a paranoid.",
        translation: "他被描述为妄想症患者。",
        source: undefined,
        grammar_pattern: undefined,
        audio: undefined,
        labels: [],
      },
    ]);
  });

  it("does not promote HTML asset audio to top-level pronunciation audio", () => {
    const entry = toDictionaryDisplayEntry({
      source_id: "local_ldoce",
      word: "humanity",
      headword: "humanity",
      pronunciations: [
        {
          value: "hjuːˈmænəti",
          region: "uk",
          audio: { api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3" },
        },
      ],
      audio: [
        { api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3" },
        { api_url: "/dict/resource?path=hwd/ame/e/humanity.mp3" },
      ],
      assets: [
        {
          type: "audio",
          role: "pronunciation",
          original_path: "hwd/bre/4/humanity0205.mp3",
          api_url:
            "/api/dictionary/sources/local_ldoce/assets/hwd/bre/4/humanity0205.mp3",
          media_type: "audio/mpeg",
        },
        {
          type: "audio",
          role: "example",
          original_path: "exa/bre/0/p008-001823562.mp3",
          api_url:
            "/api/dictionary/sources/local_ldoce/assets/exa/bre/0/p008-001823562.mp3",
          media_type: "audio/mpeg",
        },
      ],
    });

    expect(entry?.audio.map((audio) => audio.api_url)).toEqual([
      "/dict/resource?path=hwd/bre/4/humanity0205.mp3",
      "/dict/resource?path=hwd/ame/e/humanity.mp3",
    ]);
    expect(entry?.assets).toHaveLength(2);
  });

  it("normalizes ECDICT space-only part-of-speech prefixes from existing artifacts", () => {
    const entry = toDictionaryDisplayEntry({
      source_id: "free_ecdict",
      word: "humanities",
      headword: "humanities",
      senses: [
        {
          index: 1,
          definitions: [
            {
              text: "n studies intended to provide general knowledge and intellectual skills",
            },
          ],
        },
      ],
      definitions: [
        {
          text: "n studies intended to provide general knowledge and intellectual skills",
        },
      ],
    });

    expect(entry?.senses[0]?.part_of_speech).toBe("noun");
    expect(entry?.senses[0]?.definition).toBe(
      "studies intended to provide general knowledge and intellectual skills",
    );
    expect(entry?.definitions[0]?.text).toBe(
      "studies intended to provide general knowledge and intellectual skills",
    );
  });

  it("does not strip ambiguous ECDICT article-like prefixes", () => {
    const entry = toDictionaryDisplayEntry({
      source_id: "free_ecdict",
      word: "artist",
      headword: "artist",
      definitions: [{ text: "a person who creates art" }],
    });

    expect(entry?.senses[0]?.part_of_speech).toBeUndefined();
    expect(entry?.senses[0]?.definition).toBe("a person who creates art");
  });
});
