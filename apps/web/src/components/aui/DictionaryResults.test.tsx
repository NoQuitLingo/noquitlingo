/** @vitest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toDictionaryDisplayEntry } from "@lumoralingo/shared";

import DictionaryResults from "./DictionaryResults";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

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

  it("looks up phrasal verb entries when clicked", () => {
    const onLookupTerm = vi.fn();

    render(
      <DictionaryResults
        word="bulk"
        source="Collins"
        entries={[
          {
            headword: "bulk",
            senses: [],
            phrasal_verbs: [{ phrase: "bulk up", type: "phrasal_verb" }],
          },
        ] as never[]}
        onLookupTerm={onLookupTerm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Look up bulk up" }));

    expect(onLookupTerm).toHaveBeenCalledWith("bulk up", {
      sourceTerm: "bulk",
      relation: "phrasal_verb",
    });
  });

  it("looks up cross-reference targets when clicked", () => {
    const onLookupTerm = vi.fn();

    render(
      <DictionaryResults
        word="bulk"
        source="Collins"
        entries={[
          {
            headword: "bulk",
            senses: [],
            links: [
              {
                label: "bulk up",
                target: "bulk up",
                relation: "cross_reference",
              },
            ],
          },
        ] as never[]}
        onLookupTerm={onLookupTerm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Look up bulk up" }));

    expect(onLookupTerm).toHaveBeenCalledWith("bulk up", {
      sourceTerm: "bulk",
      relation: "cross_reference",
    });
  });

  it("uses the requested lookup text as cross-reference origin when a phrase falls back to a headword entry", () => {
    const onLookupTerm = vi.fn();

    render(
      <DictionaryResults
        word="levels of closeness"
        source="Collins"
        entries={[
          {
            headword: "close",
            senses: [],
            links: [
              {
                label: "similar",
                target: "similar",
                relation: "cross_reference",
              },
            ],
          },
        ] as never[]}
        onLookupTerm={onLookupTerm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Look up similar" }));

    expect(onLookupTerm).toHaveBeenCalledWith("similar", {
      sourceTerm: "levels of closeness",
      relation: "cross_reference",
    });
  });

  it("looks up related terms when clicked", () => {
    const onLookupTerm = vi.fn();

    render(
      <DictionaryResults
        word="humanities"
        source="Free Wiktextract"
        entries={[
          {
            headword: "humanities",
            senses: [],
            related_terms: [{ term: "arts", relation: "related" }],
          },
        ] as never[]}
        onLookupTerm={onLookupTerm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Look up arts" }));

    expect(onLookupTerm).toHaveBeenCalledWith("arts", {
      sourceTerm: "humanities",
      relation: "related",
    });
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

  it("renders runtime dictionary structure beyond legacy fields", () => {
    const runtimeEntry = toDictionaryDisplayEntry({
      source_id: "free_wiktextract_en",
      word: "humanities",
      headword: "humanities",
      translations: ["translation-only gloss"],
      audio: [
        {
          api_url: "/dictionary/humanities.mp3",
          media_type: "audio/mpeg",
        },
      ],
      forms: [
        {
          form: "humanities",
          label: "plural",
          audio: { api_url: "/dictionary/humanities-form.mp3" },
        },
      ],
      senses: [
        {
          index: 1,
          part_of_speech: "noun",
          definitions: [{ text: "The study of human culture." }],
          examples: [
            {
              text: "She studied humanities.",
              audio: { api_url: "/dictionary/humanities-example.mp3" },
            },
          ],
          labels: ["plural_only"],
          related_terms: [
            { term: "liberal arts", relation: "synonym" },
            { term: "science", relation: "antonym" },
          ],
          collocations: [
            {
              phrase: "digital humanities",
              type: "collocation",
              definitions: [{ text: "Computing applied to culture." }],
            },
          ],
        },
      ],
      phrases: [
        {
          phrase: "the humanities",
          type: "phrase",
          definitions: [{ text: "Academic subjects about culture." }],
        },
      ],
      idioms: [
        {
          phrase: "milk of human kindness",
          type: "idiom",
          definitions: [{ text: "Natural compassion." }],
        },
      ],
      links: [
        {
          relation: "form_of",
          target: "humanity",
          label: "plural of humanity",
        },
      ],
      assets: [
        {
          type: "audio",
          role: "pronunciation",
          api_url: "/dictionary/humanities.mp3",
          caption: "Humanities audio",
          media_type: "audio/mpeg",
        },
        {
          type: "image",
          api_url: "/dictionary/humanities.png",
          caption: "Humanities diagram",
        },
      ],
      related_terms: [{ term: "arts", relation: "related" }],
    });

    const html = renderToStaticMarkup(
      <DictionaryResults
        word="humanities"
        source="Free Wiktextract"
        entries={[runtimeEntry!] as never[]}
      />,
    );

    expect(html).toContain("The study of human culture.");
    expect(html).toContain("plural only");
    expect(html).toContain("antonym: science");
    expect(html).toContain("digital humanities");
    expect(html).toContain("the humanities");
    expect(html).toContain("milk of human kindness");
    expect(html).toContain("plural of humanity");
    expect(html).toContain('aria-label="Play Audio"');
    expect(html).toContain('aria-label="Play humanities audio"');
    expect(html).toContain('aria-label="Play example audio"');
    expect(html).not.toContain(">Audio</button>");
    expect(html).not.toContain("Humanities audio");
    expect(html).not.toContain("Humanities diagram");
    expect(html).not.toContain("Media");
    expect(html).toContain(
      'src="http://localhost:3000/dictionary/humanities.png"',
    );
    expect(html).not.toContain('href="/dictionary/humanities.mp3"');
    expect(html).toContain("related: arts");
  });

  it("renders translation-only runtime entries as visible content", () => {
    const runtimeEntry = toDictionaryDisplayEntry({
      source_id: "free_ecdict",
      word: "karezza",
      headword: "karezza",
      translations: ["translation-only gloss"],
    });

    const html = renderToStaticMarkup(
      <DictionaryResults
        word="karezza"
        source="Free ECDICT"
        entries={[runtimeEntry!] as never[]}
      />,
    );

    expect(html).toContain("translation-only gloss");
  });

  it("groups inferred LDOCE headword audio by region without duplicating IPA", () => {
    const html = renderToStaticMarkup(
      <DictionaryResults
        word="humanities"
        source="Local LDOCE"
        entries={[
          {
            headword: "humanity",
            part_of_speech: "noun",
            pronunciation: "hjuːˈmænəti",
            pronunciation_uk: "hjuːˈmænəti",
            audio_uk: {
              api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3",
            },
            audio: [
              { api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3" },
              { api_url: "/dict/resource?path=hwd/ame/e/humanity.mp3" },
            ],
            senses: [],
          },
        ] as never[]}
      />,
    );

    expect(html).toContain(">UK</span>");
    expect(html).toContain(">US</span>");
    expect(html).toContain('aria-label="Play UK audio"');
    expect(html).toContain('aria-label="Play US audio"');
    expect(html).not.toContain('aria-label="Play Audio 2"');
    expect(html.match(/hju/g) || []).toHaveLength(1);
  });

  it("renders Collins form audio on a separate forms row", () => {
    const runtimeEntry = toDictionaryDisplayEntry({
      source_id: "local_collins",
      word: "humanity",
      headword: "humanity",
      pronunciations: [
        {
          value: "hjuːmænɪti",
          region: "uk",
          audio: {
            original_path: "sound://COLmp3/27087.mp3",
            api_url: "/dict/resource?path=COLmp3/27087.mp3",
          },
        },
        {
          value: "hjuˈmænəti",
          region: "us",
          audio: {
            original_path: "sound://COLmp3/en_us_humanity.mp3",
            api_url: "/dict/resource?path=COLmp3/en_us_humanity.mp3",
          },
        },
      ],
      forms: [
        {
          form: "humanities",
          label: "plural",
          audio: {
            original_path: "sound://COLmp3/27086.mp3",
            api_url: "/dict/resource?path=COLmp3/27086.mp3",
          },
        },
      ],
    });

    const html = renderToStaticMarkup(
      <DictionaryResults
        word="humanities"
        source="Local Collins"
        entries={[runtimeEntry!] as never[]}
      />,
    );

    expect(html).toContain('aria-label="Play UK audio"');
    expect(html).toContain('aria-label="Play US audio"');
    expect(html).toContain("Forms");
    expect(html).toContain('aria-label="Play humanities audio"');
    expect(html.indexOf("Forms")).toBeLessThan(
      html.indexOf('aria-label="Play humanities audio"'),
    );
  });

  it("does not render dictionary speaker icons as media resources", () => {
    const html = renderToStaticMarkup(
      <DictionaryResults
        word="humanity"
        source="LDOCE"
        entries={[
          {
            headword: "humanity",
            audio: [{ api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3" }],
            assets: [
              {
                type: "image",
                role: "illustration",
                original_path: "img/spkr_r.png",
                api_url:
                  "/api/dictionary/sources/local_ldoce/assets/img/spkr_r.png",
                media_type: "image/png",
              },
              {
                type: "image",
                role: "illustration",
                original_path: "img/spkr_b.png",
                api_url:
                  "/api/dictionary/sources/local_ldoce/assets/img/spkr_b.png",
                media_type: "image/png",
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
            senses: [],
          },
        ] as never[]}
      />,
    );

    expect(html).toContain('aria-label="Play UK audio"');
    expect(html).not.toContain("Media");
    expect(html).not.toContain("spkr_r.png");
    expect(html).not.toContain("spkr_b.png");
    expect(html).not.toContain("p008-001823562.mp3");
  });

  it("plays relative dictionary audio URLs through the resolved backend origin", () => {
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        backendOverrideEnabled: true,
        backendBaseUrl: "https://api.example.com",
      }),
    );

    const play = vi.fn().mockResolvedValue(undefined);
    const audioConstructor = vi.fn().mockImplementation((src: string) => ({
      src,
      play,
    }));
    vi.stubGlobal("Audio", audioConstructor);

    render(
      <DictionaryResults
        word="humanity"
        source="Local Collins"
        entries={[
          {
            headword: "humanity",
            audio: [{ api_url: "/dict/resource?path=COLmp3/27087.mp3" }],
            senses: [],
          },
        ] as never[]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Play Audio 1" }));

    expect(audioConstructor).toHaveBeenCalledWith(
      "https://api.example.com/dict/resource?path=COLmp3/27087.mp3",
    );
    expect(play).toHaveBeenCalled();
  });

  it("renders relative dictionary image assets through the resolved backend origin", () => {
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        backendOverrideEnabled: true,
        backendBaseUrl: "https://api.example.com",
      }),
    );

    const html = renderToStaticMarkup(
      <DictionaryResults
        word="humanity"
        source="Local LDOCE"
        entries={[
          {
            headword: "humanity",
            assets: [
              {
                type: "image",
                role: "illustration",
                api_url:
                  "/api/dictionary/sources/local_ldoce/assets/pic/humanity.jpg",
                media_type: "image/jpeg",
              },
            ],
            senses: [],
          },
        ] as never[]}
      />,
    );

    expect(html).toContain(
      'src="https://api.example.com/api/dictionary/sources/local_ldoce/assets/pic/humanity.jpg"',
    );
  });
});
