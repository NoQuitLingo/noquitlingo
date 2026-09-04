import React from "react";
import { StyleSheet } from "react-native";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { toDictionaryDisplayEntry } from "@lumoralingo/shared";

import DictionaryResults from "./DictionaryResults";

jest.mock("lucide-react-native", () => ({
  ChevronDown: () => null,
  ChevronRight: () => null,
  Volume2: () => null,
}));

jest.mock("expo-image", () => ({
  Image: "ExpoImage",
}));

const mockPlay = jest.fn();
const mockPlayers: Array<{
  addListener: jest.Mock;
  pause: jest.Mock;
  play: jest.Mock;
  remove: jest.Mock;
}> = [];
const mockCreateAudioPlayer = jest.fn((_source: unknown, _options: unknown) => {
  const player = {
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    play: mockPlay,
    pause: jest.fn(),
    remove: jest.fn(),
  };
  mockPlayers.push(player);
  return player;
});

jest.mock("expo-audio", () => ({
  createAudioPlayer: (source: unknown, options: unknown) =>
    mockCreateAudioPlayer(source, options),
}));

jest.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "http://192.168.1.20:8000",
}));

jest.mock("@lumoralingo/api", () => ({
  authService: {
    getAccessToken: jest.fn().mockResolvedValue("test-token"),
    isTokenExpired: jest.fn().mockResolvedValue(false),
    refreshAccessToken: jest.fn(),
  },
}));

const entries = [
  {
    headword: "much",
    part_of_speech: "determiner",
    senses: [
      {
        definition: "a large amount",
        definition_cn: "很多",
        examples: [
          { text: "There is much to do.", translation: "有很多事要做。" },
        ],
      },
    ],
    collocations: [{ pattern: "much more", examples: [] }],
  },
];

describe("DictionaryResults rendering", () => {
  beforeEach(() => {
    mockCreateAudioPlayer.mockClear();
    mockPlay.mockClear();
    mockPlayers.length = 0;
  });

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

  it("keeps each collocation summary on one compact disclosure row", () => {
    render(
      <DictionaryResults
        word="attempt"
        source="LDOCE"
        entries={[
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
        ]}
      />,
    );

    const collapsedRow = screen.getByLabelText(
      "Show examples for make an attempt",
    );
    expect(collapsedRow.props.accessibilityState).toMatchObject({
      expanded: false,
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-collocation-summary-0").props.style,
      ),
    ).toMatchObject({
      alignItems: "center",
      flexDirection: "row",
      width: "100%",
    });
    expect(screen.queryByText("verb phrase")).toBeNull();
    expect(screen.queryByText("(1 example)")).toBeNull();
    expect(screen.getByText("a serious attempt")).toBeTruthy();
    expect(screen.queryByText("She made an attempt to explain.")).toBeNull();

    fireEvent.press(collapsedRow);

    const expandedRow = screen.getByLabelText(
      "Hide examples for make an attempt",
    );
    expect(expandedRow.props.accessibilityState).toMatchObject({
      expanded: true,
    });
    expect(screen.getByText("She made an attempt to explain.")).toBeTruthy();

    fireEvent.press(expandedRow);
    expect(screen.queryByText("She made an attempt to explain.")).toBeNull();
  });

  it("reveals collocations and extra examples in batches of ten", () => {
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
        entries={[
          {
            headword: "batch",
            senses: [],
            collocations,
            extra_examples: extraExamples,
          },
        ]}
      />,
    );

    expect(screen.getByText("collocation 10")).toBeTruthy();
    expect(screen.queryByText("collocation 11")).toBeNull();
    expect(screen.getByText("(25)")).toBeTruthy();

    fireEvent.press(
      screen.getByLabelText("Show next 10 collocations, 15 remaining"),
    );

    expect(screen.getByText("collocation 20")).toBeTruthy();
    expect(screen.queryByText("collocation 21")).toBeNull();

    fireEvent.press(
      screen.getByLabelText("Show next 5 collocations, 5 remaining"),
    );

    expect(screen.getByText("collocation 25")).toBeTruthy();
    expect(screen.queryByTestId("dictionary-collocation-show-more")).toBeNull();

    fireEvent.press(screen.getByText("Extra Examples"));

    expect(screen.getAllByTestId("dictionary-extra-example-row")).toHaveLength(
      10,
    );
    expect(screen.getByText("Extra example 10.")).toBeTruthy();
    expect(screen.queryByText("Extra example 11.")).toBeNull();

    fireEvent.press(
      screen.getByLabelText("Show next 10 extra examples, 13 remaining"),
    );

    expect(screen.getAllByTestId("dictionary-extra-example-row")).toHaveLength(
      20,
    );
    expect(screen.getByText("Extra example 20.")).toBeTruthy();

    fireEvent.press(
      screen.getByLabelText("Show next 3 extra examples, 3 remaining"),
    );

    expect(screen.getAllByTestId("dictionary-extra-example-row")).toHaveLength(
      23,
    );
    expect(screen.getByText("Extra example 23.")).toBeTruthy();
    expect(
      screen.queryByTestId("dictionary-extra-example-show-more"),
    ).toBeNull();
  });

  it("reveals senses and their examples incrementally", () => {
    const senses = Array.from({ length: 7 }, (_, senseIndex) => ({
      definition: `Definition ${senseIndex + 1}`,
      examples: Array.from({ length: 5 }, (_, exampleIndex) => ({
        text: `Sense ${senseIndex + 1} example ${exampleIndex + 1}.`,
      })),
    }));

    render(
      <DictionaryResults
        word="dense"
        source="LDOCE"
        entries={[{ headword: "dense", senses }]}
      />,
    );

    expect(screen.getByText("Definition 1")).toBeTruthy();
    expect(screen.queryByText("Definition 2")).toBeNull();
    expect(screen.getByText("Sense 1 example 2.")).toBeTruthy();
    expect(screen.queryByText("Sense 1 example 3.")).toBeNull();

    fireEvent.press(screen.getByLabelText("Show next 3 senses, 6 remaining"));

    expect(screen.getByText("Definition 4")).toBeTruthy();
    expect(screen.queryByText("Definition 5")).toBeNull();

    fireEvent.press(screen.getByLabelText("Show 3 more examples for sense 1"));
    expect(screen.getByText("Sense 1 example 5.")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Show fewer examples for sense 1"));
    expect(screen.queryByText("Sense 1 example 3.")).toBeNull();

    fireEvent.press(screen.getByLabelText("Show next 3 senses, 3 remaining"));
    expect(screen.getByText("Definition 7")).toBeTruthy();
    expect(screen.queryByTestId("dictionary-sense-show-more-0")).toBeNull();
  });

  it("defers supplemental sections for unusually large entries", () => {
    const relatedTerms = Array.from({ length: 61 }, (_, index) => ({
      term: `related ${index + 1}`,
      relation: "related",
    }));

    render(
      <DictionaryResults
        word="broad"
        source="LDOCE"
        entries={[
          {
            headword: "broad",
            senses: [{ definition: "Covering many things." }],
            related_terms: relatedTerms,
            collocations: [{ pattern: "broad range", examples: [] }],
          },
        ]}
      />,
    );

    expect(screen.getByText("Covering many things.")).toBeTruthy();
    expect(screen.queryByText("Related Terms")).toBeNull();
    expect(screen.queryByText("broad range")).toBeNull();

    fireEvent.press(
      screen.getByLabelText("Show more dictionary details for broad"),
    );

    expect(screen.getByText("Related Terms")).toBeTruthy();
    expect(screen.getByText("related: related 1")).toBeTruthy();
    expect(screen.getByText("broad range")).toBeTruthy();
    expect(screen.queryByTestId("dictionary-details-show-more-0")).toBeNull();
  });

  it("keeps collocation translation independent from example disclosure", () => {
    render(
      <DictionaryResults
        word="order"
        source="LDOCE"
        entries={[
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
        ]}
      />,
    );

    expect(screen.getByText("obey an order")).toBeTruthy();
    expect(screen.queryByText("服从命令")).toBeNull();
    expect(screen.queryByText("他们拒绝服从命令。")).toBeNull();
    expect(screen.getAllByText("Translate")).toHaveLength(1);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-collocation-summary-0").props.style,
      ),
    ).toMatchObject({
      minHeight: 32,
      paddingBottom: 0,
      paddingTop: 6,
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-collocation-translation-0").props.style,
      ),
    ).toMatchObject({
      paddingBottom: 4,
      paddingHorizontal: 4,
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-collocation-translation-0").props.style,
      ).paddingVertical,
    ).toBeUndefined();

    fireEvent.press(screen.getByText("Translate"));
    expect(screen.getByText("服从命令")).toBeTruthy();
    expect(screen.queryByText("They refused to obey the order.")).toBeNull();
    fireEvent.press(screen.getByText("服从命令"));

    fireEvent.press(screen.getByLabelText("Show examples for obey an order"));

    expect(screen.getByText("They refused to obey the order.")).toBeTruthy();
    expect(
      screen.queryByText("They refused to obey the order.他们拒绝服从命令。"),
    ).toBeNull();
    expect(screen.queryByText("服从命令")).toBeNull();
    expect(screen.queryByText("他们拒绝服从命令。")).toBeNull();
    expect(screen.getAllByText("Translate")).toHaveLength(2);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-collocation-summary-0").props.style,
      ).backgroundColor,
    ).toBeUndefined();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-collocation-examples-0").props.style,
      ).backgroundColor,
    ).toBeUndefined();

    fireEvent.press(screen.getAllByText("Translate")[0]);
    expect(screen.getByText("服从命令")).toBeTruthy();
    expect(screen.queryByText("他们拒绝服从命令。")).toBeNull();

    fireEvent.press(screen.getByText("Translate"));
    expect(screen.getByText("他们拒绝服从命令。")).toBeTruthy();
  });

  it("does not create an examples disclosure for translation-only collocations", () => {
    render(
      <DictionaryResults
        word="order"
        source="LDOCE"
        entries={[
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
        ]}
      />,
    );

    expect(screen.getByText("issue an order")).toBeTruthy();
    expect(screen.queryByLabelText(/examples for issue an order/)).toBeNull();
    expect(screen.queryByText("发布命令")).toBeNull();

    fireEvent.press(screen.getByText("Translate"));
    expect(screen.getByText("发布命令")).toBeTruthy();
    expect(
      screen.queryByTestId("dictionary-collocation-examples-0"),
    ).toBeNull();
  });

  it("keeps ECDICT entry tags on a single horizontal row", () => {
    render(
      <DictionaryResults
        word="stipulate"
        source="Free ECDICT"
        entries={[
          {
            source_id: "free_ecdict",
            headword: "stipulate",
            tags: ["toefl", "ielts", "gre"],
            senses: [{ definition: "specify as a condition", index: 1 }],
          },
        ]}
      />,
    );

    const tagRow = screen.getByTestId("dictionary-entry-header-tags");
    expect(tagRow.props.horizontal).toBe(true);
    expect(screen.getByText("toefl")).toBeTruthy();
    expect(screen.getByText("ielts")).toBeTruthy();
    expect(screen.getByText("gre")).toBeTruthy();
  });

  it("renders Collins phrasal verbs when the API returns plain strings", () => {
    render(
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

    expect(screen.getByText("Phrasal Verbs")).toBeTruthy();
    expect(screen.getByText("fly at")).toBeTruthy();
    expect(screen.getByText("fly into")).toBeTruthy();
  });

  it("looks up phrasal verb entries when pressed", () => {
    const onLookupTerm = jest.fn();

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

    fireEvent.press(screen.getByLabelText("Look up bulk up"));

    expect(onLookupTerm).toHaveBeenCalledWith("bulk up", {
      sourceTerm: "bulk",
      relation: "phrasal_verb",
    });
  });

  it("looks up cross-reference targets when pressed", () => {
    const onLookupTerm = jest.fn();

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

    fireEvent.press(screen.getByLabelText("Look up bulk up"));

    expect(onLookupTerm).toHaveBeenCalledWith("bulk up", {
      sourceTerm: "bulk",
      relation: "cross_reference",
    });
  });

  it("uses the requested lookup text as cross-reference origin when a phrase falls back to a headword entry", () => {
    const onLookupTerm = jest.fn();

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

    fireEvent.press(screen.getByLabelText("Look up similar"));

    expect(onLookupTerm).toHaveBeenCalledWith("similar", {
      sourceTerm: "levels of closeness",
      relation: "cross_reference",
    });
  });

  it("renders Collins sense-level metadata and note examples", () => {
    render(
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

    expect(screen.getByText("Frequency 2/5")).toBeTruthy();
    expect(screen.getByText("UK")).toBeTruthy();
    expect(screen.getByText("US")).toBeTruthy();
    expect(screen.getByLabelText("Play UK audio")).toBeTruthy();
    expect(screen.getByLabelText("Play US audio")).toBeTruthy();
    expect(screen.getByText("V-ERG")).toBeTruthy();
    expect(screen.getByText("COOKING")).toBeTruthy();
    expect(screen.getByText("VERB noun")).toBeTruthy();
    expect(screen.getByText("stew")).toBeTruthy();
    expect(screen.getByText("bubble")).toBeTruthy();
    expect(screen.getByText("Simmer is also a noun.")).toBeTruthy();
    expect(screen.getByText("Give it a simmer.")).toBeTruthy();
  });

  it("reveals Collins note translations on demand", () => {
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

    expect(
      screen.getByText("A paranoid is someone who is paranoid."),
    ).toBeTruthy();
    expect(screen.queryByText("偏执狂患者；妄想症患者")).toBeNull();

    fireEvent.press(screen.getByText("Translate"));

    expect(screen.getByText("偏执狂患者；妄想症患者")).toBeTruthy();
  });

  it("renders runtime dictionary structure beyond legacy fields", () => {
    const runtimeEntry = toDictionaryDisplayEntry({
      source_id: "free_wiktextract_en",
      word: "humanities",
      headword: "humanities",
      senses: [
        {
          index: 1,
          part_of_speech: "noun",
          definitions: [{ text: "The study of human culture." }],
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
      forms: [
        {
          form: "humanities",
          label: "plural",
          audio: { api_url: "/dictionary/humanities-form.mp3" },
        },
      ],
    });

    const rendered = render(
      <DictionaryResults
        word="humanities"
        source="Free Wiktextract"
        entries={[runtimeEntry!]}
      />,
    );

    expect(screen.getByText("The study of human culture.")).toBeTruthy();
    expect(screen.getByText("plural only")).toBeTruthy();
    expect(screen.getByText("antonym: science")).toBeTruthy();
    expect(screen.getAllByText("digital humanities").length).toBeGreaterThan(0);
    expect(screen.getByText("the humanities")).toBeTruthy();
    expect(screen.getByText("milk of human kindness")).toBeTruthy();
    expect(screen.getByText("Cross References")).toBeTruthy();
    expect(
      screen.getByText("plural of humanity", { exact: false }),
    ).toBeTruthy();
    expect(screen.getByText("Forms")).toBeTruthy();
    expect(screen.getByText("(plural)")).toBeTruthy();
    expect(screen.queryByText("Humanities audio")).toBeNull();
    expect(screen.queryByText("Humanities diagram")).toBeNull();
    const image = rendered.UNSAFE_getByType(
      "ExpoImage" as unknown as React.ComponentType<unknown>,
    );
    expect(image.props.source).toEqual({
      uri: "http://192.168.1.20:8000/dictionary/humanities.png",
    });
    expect(screen.queryByText("Media")).toBeNull();
    expect(screen.getByText("Related Terms")).toBeTruthy();
    expect(
      screen.getAllByText("arts", { exact: false }).length,
    ).toBeGreaterThan(0);
  });

  it("looks up related terms when pressed", () => {
    const onLookupTerm = jest.fn();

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

    fireEvent.press(screen.getByLabelText("Look up arts"));

    expect(onLookupTerm).toHaveBeenCalledWith("arts", {
      sourceTerm: "humanities",
      relation: "related",
    });
  });

  it("renders translation-only runtime entries as visible content", () => {
    const runtimeEntry = toDictionaryDisplayEntry({
      source_id: "free_ecdict",
      word: "karezza",
      headword: "karezza",
      translations: ["translation-only gloss"],
    });

    render(
      <DictionaryResults
        word="karezza"
        source="Free ECDICT"
        entries={[runtimeEntry!]}
      />,
    );

    expect(screen.getByText("translation-only gloss")).toBeTruthy();
  });

  it("separates expanded extra examples with light dividers", () => {
    render(
      <DictionaryResults
        word="context"
        source="Local LDOCE"
        entries={
          [
            {
              headword: "context",
              senses: [],
              extra_examples: [
                { text: "The clue depends on context." },
                { text: "Read the word in context." },
                { text: "Context changes the tone." },
              ],
            },
          ] as never[]
        }
      />,
    );

    fireEvent.press(screen.getByText("Extra Examples"));

    const rows = screen.getAllByTestId("dictionary-extra-example-row");
    expect(rows).toHaveLength(3);
    expect(StyleSheet.flatten(rows[0].props.style)?.borderTopWidth).toBeFalsy();
    expect(StyleSheet.flatten(rows[1].props.style)).toMatchObject({
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingTop: 10,
      marginTop: 10,
    });
  });

  it("groups inferred headword audio by region without duplicating IPA", () => {
    render(
      <DictionaryResults
        word="humanities"
        source="Local LDOCE"
        entries={
          [
            {
              headword: "humanity",
              part_of_speech: "noun",
              pronunciation: "hju-mane-ti",
              pronunciation_uk: "hju-mane-ti",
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

    expect(screen.getByText("UK")).toBeTruthy();
    expect(screen.getByText("US")).toBeTruthy();
    expect(screen.getByLabelText("Play UK audio")).toBeTruthy();
    expect(screen.getByLabelText("Play US audio")).toBeTruthy();
    expect(screen.getAllByText("/hju-mane-ti/")).toHaveLength(1);
  });

  it("plays local dictionary audio through the mobile backend origin", async () => {
    render(
      <DictionaryResults
        word="humanities"
        source="Local LDOCE"
        entries={
          [
            {
              headword: "humanity",
              pronunciation_uk: "hju-mane-ti",
              audio_uk: {
                api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3",
              },
              senses: [],
            },
          ] as never[]
        }
      />,
    );

    fireEvent.press(screen.getByLabelText("Play UK audio"));

    await waitFor(() => {
      expect(mockCreateAudioPlayer).toHaveBeenCalledWith(
        {
          uri: "http://192.168.1.20:8000/dict/resource?path=hwd/bre/4/humanity0205.mp3",
          headers: { Authorization: "Bearer test-token" },
        },
        { updateInterval: 500 },
      );
    });
    expect(mockPlay).toHaveBeenCalled();
  });

  it("stops the previous dictionary audio player before starting another clip", async () => {
    render(
      <DictionaryResults
        word="humanities"
        source="Local LDOCE"
        entries={
          [
            {
              headword: "humanity",
              pronunciation_uk: "hju-mane-ti",
              pronunciation_us: "hju-mane-ti",
              audio_uk: {
                api_url: "/dict/resource?path=hwd/bre/4/humanity0205.mp3",
              },
              audio_us: {
                api_url: "/dict/resource?path=hwd/ame/e/humanity.mp3",
              },
              senses: [],
            },
          ] as never[]
        }
      />,
    );

    fireEvent.press(screen.getByLabelText("Play UK audio"));
    await waitFor(() => expect(mockPlayers).toHaveLength(1));

    fireEvent.press(screen.getByLabelText("Play US audio"));
    await waitFor(() => expect(mockPlayers).toHaveLength(2));

    expect(mockPlayers[0].pause).toHaveBeenCalled();
    expect(mockPlayers[0].remove).toHaveBeenCalled();
    expect(mockPlayers[1].addListener).toHaveBeenCalledWith(
      "playbackStatusUpdate",
      expect.any(Function),
    );
  });
});
