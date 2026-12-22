/** @vitest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toDictionaryDisplayEntry } from "@noquitlingo/shared";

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
        entries={
          [
            {
              headword: "fly",
              senses: [],
              phrasal_verbs: ["fly at", "fly into"],
            },
          ] as never[]
        }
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
        entries={
          [
            {
              headword: "bulk",
              senses: [],
              phrasal_verbs: [{ phrase: "bulk up", type: "phrasal_verb" }],
            },
          ] as never[]
        }
        onLookupTerm={onLookupTerm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Look up bulk up" }));

    expect(onLookupTerm).toHaveBeenCalledWith("bulk up", {
      sourceTerm: "bulk",
      relation: "phrasal_verb",
    });
  });

  it("shows cross-reference targets without a redundant prefix and looks them up when clicked", () => {
    const onLookupTerm = vi.fn();

    render(
      <DictionaryResults
        word="bulk"
        source="Collins"
        entries={
          [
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
          ] as never[]
        }
        onLookupTerm={onLookupTerm}
      />,
    );

    const reference = screen.getByRole("button", { name: "Look up bulk up" });
    expect(screen.getByText("Cross References")).toBeTruthy();
    expect(reference.textContent).toBe("bulk up");

    fireEvent.click(reference);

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
        entries={
          [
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
          ] as never[]
        }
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
        entries={
          [
            {
              headword: "humanities",
              senses: [],
              related_terms: [{ term: "arts", relation: "related" }],
            },
          ] as never[]
        }
        onLookupTerm={onLookupTerm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Look up arts" }));

    expect(onLookupTerm).toHaveBeenCalledWith("arts", {
      sourceTerm: "humanities",
      relation: "related",
    });
  });

  it("shows collocations as compact rows without cards or example counts", () => {
    render(
      <DictionaryResults
        word="attempt"
        source="LDOCE"
        entries={
          [
            {
              headword: "attempt",
              senses: [],
              collocations: [
                {
                  pattern: "make an attempt",
                  part_of_speech: "verb_phrase",
                  examples: [{ text: "She made an attempt to explain." }],
                },
                { pattern: "a serious attempt", examples: [] },
              ],
            },
          ] as never[]
        }
      />,
    );

    const list = screen.getByTestId("dictionary-collocation-list");
    const expandableRow = screen.getByTestId("dictionary-collocation-row-0");
    const disclosure = screen.getByRole("button", {
      name: "Show examples for make an attempt",
    });

    expect(screen.getByText("make an attempt")).toBeTruthy();
    expect(screen.getByText("a serious attempt")).toBeTruthy();
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/1 example/i)).toBeNull();
    expect(screen.queryByText("verb phrase")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: /examples for a serious attempt/i,
      }),
    ).toBeNull();
    expect(list.className).not.toContain("bg-");
    expect(expandableRow.className).not.toContain("bg-");
  });

  it("reveals collocations and extra examples in batches of ten", async () => {
    const user = userEvent.setup();
    const collocations = Array.from({ length: 25 }, (_, index) => ({
      pattern: `collocation ${index + 1}`,
      examples: [],
    }));
    const extraExamples = Array.from({ length: 23 }, (_, index) => ({
      text: `Extra example ${index + 1}.`,
    }));

    render(
      <DictionaryResults
        word="batch"
        source="LDOCE"
        entries={
          [
            {
              headword: "batch",
              senses: [],
              collocations,
              extra_examples: extraExamples,
            },
          ] as never[]
        }
      />,
    );

    expect(screen.getByText("collocation 10")).toBeTruthy();
    expect(screen.queryByText("collocation 11")).toBeNull();
    expect(screen.getByText("(25)")).toBeTruthy();

    await user.click(
      screen.getByRole("button", {
        name: "Show next 10 collocations, 15 remaining",
      }),
    );

    expect(screen.getByText("collocation 20")).toBeTruthy();
    expect(screen.queryByText("collocation 21")).toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: "Show next 5 collocations, 5 remaining",
      }),
    );

    expect(screen.getByText("collocation 25")).toBeTruthy();
    expect(screen.queryByTestId("dictionary-collocation-show-more")).toBeNull();

    await user.click(screen.getByRole("button", { name: /Extra Examples/ }));

    expect(screen.getAllByTestId("dictionary-extra-example-row")).toHaveLength(
      10,
    );
    expect(screen.getByText("Extra example 10.")).toBeTruthy();
    expect(screen.queryByText("Extra example 11.")).toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: "Show next 10 extra examples, 13 remaining",
      }),
    );

    expect(screen.getAllByTestId("dictionary-extra-example-row")).toHaveLength(
      20,
    );
    expect(screen.getByText("Extra example 20.")).toBeTruthy();

    await user.click(
      screen.getByRole("button", {
        name: "Show next 3 extra examples, 3 remaining",
      }),
    );

    expect(screen.getAllByTestId("dictionary-extra-example-row")).toHaveLength(
      23,
    );
    expect(screen.getByText("Extra example 23.")).toBeTruthy();
    expect(
      screen.queryByTestId("dictionary-extra-example-show-more"),
    ).toBeNull();
  });

  it("keeps collocation and example translations separate and hidden", async () => {
    const user = userEvent.setup();

    render(
      <DictionaryResults
        word="order"
        source="LDOCE"
        entries={
          [
            {
              headword: "order",
              senses: [],
              collocations: [
                {
                  pattern: "obey an order服从命令",
                  examples: [
                    {
                      text: "They refused to obey the order.他们拒绝服从命令。",
                    },
                  ],
                },
              ],
            },
          ] as never[]
        }
      />,
    );

    const row = screen.getByTestId("dictionary-collocation-row-0");
    const disclosure = within(row).getByRole("button", {
      name: "Show examples for obey an order",
    });
    const translationArea = screen.getByTestId(
      "dictionary-collocation-translation-0",
    );

    expect(screen.getByText("obey an order")).toBeTruthy();
    expect(screen.queryByText("服从命令")).toBeNull();
    expect(screen.queryByText("他们拒绝服从命令。")).toBeNull();
    expect(within(row).getAllByText("Translate")).toHaveLength(1);
    expect(disclosure.className).toContain("pb-0 pt-1.5");
    expect(translationArea.className).toContain("px-1 pb-2");
    expect(
      within(translationArea).getByRole("button", { name: "Translate" })
        .className,
    ).toContain("mt-0.5");

    await user.click(
      within(translationArea).getByRole("button", { name: "Translate" }),
    );

    expect(screen.getByText("服从命令")).toBeTruthy();
    expect(screen.queryByText("They refused to obey the order.")).toBeNull();
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");

    await user.click(screen.getByText("服从命令"));
    await user.click(disclosure);

    const examples = screen.getByTestId("dictionary-collocation-examples-0");
    expect(screen.getByText("They refused to obey the order.")).toBeTruthy();
    expect(
      screen.queryByText("They refused to obey the order.他们拒绝服从命令。"),
    ).toBeNull();
    expect(screen.queryByText("服从命令")).toBeNull();
    expect(screen.queryByText("他们拒绝服从命令。")).toBeNull();
    expect(within(row).getAllByText("Translate")).toHaveLength(2);
    expect(examples.className).not.toContain("bg-");

    await user.click(
      within(translationArea).getByRole("button", { name: "Translate" }),
    );
    expect(screen.getByText("服从命令")).toBeTruthy();
    expect(screen.queryByText("他们拒绝服从命令。")).toBeNull();

    await user.click(
      within(examples).getByRole("button", { name: "Translate" }),
    );
    expect(screen.getByText("他们拒绝服从命令。")).toBeTruthy();
  });

  it("shows translation-only collocations without a disclosure control", async () => {
    const user = userEvent.setup();

    render(
      <DictionaryResults
        word="order"
        source="LDOCE"
        entries={
          [
            {
              headword: "order",
              senses: [],
              collocations: [
                {
                  pattern: "issue an order发布命令",
                  examples: [],
                },
              ],
            },
          ] as never[]
        }
      />,
    );

    const row = screen.getByTestId("dictionary-collocation-row-0");
    expect(screen.getByText("issue an order")).toBeTruthy();
    expect(
      within(row).queryByRole("button", {
        name: /examples for issue an order/i,
      }),
    ).toBeNull();
    expect(screen.queryByText("发布命令")).toBeNull();

    await user.click(within(row).getByRole("button", { name: "Translate" }));

    expect(screen.getByText("发布命令")).toBeTruthy();
    expect(
      screen.queryByTestId("dictionary-collocation-examples-0"),
    ).toBeNull();
  });

  it("renders Collins sense-level metadata and note examples", () => {
    const html = renderToStaticMarkup(
      <DictionaryResults
        word="simmer"
        source="Collins"
        entries={
          [
            {
              headword: "simmer",
              frequency: 2,
              audio_uk: { api_url: "/dict/resource?path=COLmp3/50560.mp3" },
              audio_us: {
                api_url: "/dict/resource?path=COLmp3/en_us_simmer.mp3",
              },
              senses: [
                {
                  index: 1,
                  definition: "When you simmer food, you cook it gently.",
                  primaryTranslation: "用文火炖",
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
                  note_examples: [
                    { text: "Give it a simmer.", translation: "炖一下。" },
                  ],
                },
              ],
            },
          ] as never[]
        }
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

  it("reveals Collins note translations on demand", async () => {
    const user = userEvent.setup();

    render(
      <DictionaryResults
        word="paranoid"
        source="Collins"
        entries={
          [
            {
              headword: "paranoid",
              senses: [
                {
                  index: 2,
                  definition: "Suffering from paranoia.",
                  note: "A paranoid is someone who is paranoid.",
                  note_translation: "偏执狂患者；妄想症患者",
                },
              ],
            },
          ] as never[]
        }
      />,
    );

    const note = screen.getByText("A paranoid is someone who is paranoid.");
    const noteRegion = note.parentElement;
    expect(noteRegion).not.toBeNull();
    expect(screen.queryByText("偏执狂患者；妄想症患者")).toBeNull();

    await user.click(
      within(noteRegion as HTMLElement).getByRole("button", {
        name: "Translate",
      }),
    );

    expect(screen.getByText("偏执狂患者；妄想症患者")).toBeTruthy();
  });

  it("renders runtime dictionary structure beyond legacy fields", () => {
    const runtimeEntry = toDictionaryDisplayEntry({
      source_id: "free_wiktextract_en",
      word: "humanities",
      headword: "humanities",
      translations: [{ text: "translation-only gloss", language: "en" }],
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
    expect(html).toContain("form of: plural of humanity");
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
      translations: [{ text: "translation-only gloss", language: "en" }],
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
        entries={
          [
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
          ] as never[]
        }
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
        entries={
          [
            {
              headword: "humanity",
              audio: [
                { api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3" },
              ],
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
          ] as never[]
        }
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
    const audioConstructor = vi.fn().mockImplementation(function (src: string) {
      return { src, play };
    });
    vi.stubGlobal("Audio", audioConstructor);

    render(
      <DictionaryResults
        word="humanity"
        source="Local Collins"
        entries={
          [
            {
              headword: "humanity",
              audio: [{ api_url: "/dict/resource?path=COLmp3/27087.mp3" }],
              senses: [],
            },
          ] as never[]
        }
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
        entries={
          [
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
          ] as never[]
        }
      />,
    );

    expect(html).toContain(
      'src="https://api.example.com/api/dictionary/sources/local_ldoce/assets/pic/humanity.jpg"',
    );
  });
});
