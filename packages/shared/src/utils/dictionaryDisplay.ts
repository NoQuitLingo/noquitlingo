import { selectDictionaryTranslations } from "./dictionaryTranslations";

export interface DictionaryDisplayAudio {
  label?: string;
  original_path?: string;
  api_url?: string;
  media_type?: string;
}

export interface DictionaryDisplayDefinition {
  text: string;
  translation?: string;
  language?: string;
  labels: string[];
}

export interface DictionaryDisplayExample {
  text?: string;
  translation?: string;
  source?: string;
  grammar_pattern?: string;
  audio?: DictionaryDisplayAudio;
  labels: string[];
}

export interface DictionaryDisplayRelatedTerm {
  term: string;
  relation?: string;
  definition?: string;
  translation?: string;
  labels: string[];
}

export interface DictionaryDisplayLink {
  type?: string;
  label?: string;
  target?: string;
  href?: string;
  relation?: string;
  source_text?: string;
}

export interface DictionaryDisplayAsset {
  type?: string;
  role?: string;
  original_path?: string;
  api_url?: string;
  media_type?: string;
  caption?: string;
  labels: string[];
}

export interface DictionaryDisplayPhrase {
  phrase?: string;
  type?: string;
  definition?: string;
  primaryTranslation?: string;
  definitions: DictionaryDisplayDefinition[];
  translations: string[];
  examples: DictionaryDisplayExample[];
  labels: string[];
}

export interface DictionaryDisplaySense {
  index?: number | string;
  grammar?: string;
  part_of_speech?: string;
  domain?: string;
  definition?: string;
  primaryTranslation?: string;
  definitions: DictionaryDisplayDefinition[];
  translations: string[];
  examples: DictionaryDisplayExample[];
  synonyms: string[];
  related_terms: DictionaryDisplayRelatedTerm[];
  labels: string[];
  tags: string[];
  note?: string;
  note_translation?: string;
  note_examples: DictionaryDisplayExample[];
  collocations: DictionaryDisplayPhrase[];
}

export interface DictionaryDisplayInflection {
  form?: string;
  label?: string;
  tags: string[];
  audio?: DictionaryDisplayAudio;
}

export interface DictionaryDisplayEntry {
  source_id?: string;
  word?: string;
  headword?: string;
  homnum?: string | number;
  part_of_speech?: string;
  pronunciation?: string;
  pronunciation_uk?: string;
  pronunciation_us?: string;
  audio_uk?: DictionaryDisplayAudio;
  audio_us?: DictionaryDisplayAudio;
  audio: DictionaryDisplayAudio[];
  frequency?: number;
  inflections?: DictionaryDisplayInflection[] | string;
  senses: DictionaryDisplaySense[];
  definitions: DictionaryDisplayDefinition[];
  translations: string[];
  tags: string[];
  labels: string[];
  phrasal_verbs: DictionaryDisplayPhrase[];
  phrases: DictionaryDisplayPhrase[];
  idioms: DictionaryDisplayPhrase[];
  collocations: DictionaryDisplayPhrase[];
  related_terms: DictionaryDisplayRelatedTerm[];
  links: DictionaryDisplayLink[];
  assets: DictionaryDisplayAsset[];
  etymology?: unknown;
  verb_table?: unknown;
  thesaurus?: unknown;
  extra_examples: DictionaryDisplayExample[];
  metadata: Record<string, unknown>;
}

const asArray = (value: unknown): any[] => (Array.isArray(value) ? value : []);

const asRecord = (value: unknown): Record<string, any> =>
  value && typeof value === "object" ? (value as Record<string, any>) : {};

const nonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const compactStrings = (values: unknown[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const text = nonEmptyString(value);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
};

const firstText = (values: unknown[]): string | undefined =>
  compactStrings(values)[0];

const ECDICT_POS_LABELS: Record<string, string> = {
  a: "adjective",
  adj: "adjective",
  adv: "adverb",
  art: "article",
  c: "conjunction",
  conj: "conjunction",
  d: "determiner",
  e: "exclamation",
  i: "preposition",
  int: "interjection",
  interj: "interjection",
  j: "adjective",
  m: "numeral",
  n: "noun",
  num: "numeral",
  o: "pronoun",
  p: "pronoun",
  prep: "preposition",
  pron: "pronoun",
  q: "quantifier",
  r: "adverb",
  t: "article",
  u: "interjection",
  v: "verb",
  vi: "intransitive verb",
  vt: "transitive verb",
  x: "unknown",
};

const ECDICT_POS_PREFIX_RE = /^\s*([A-Za-z][A-Za-z-]*)\.?\s+(.+?)\s*$/;
const ECDICT_SPACE_ONLY_POS_PREFIXES = new Set(["n", "v", "vi", "vt"]);

const isEcdictEntry = (entry: Record<string, any>) =>
  entry.source_id === "free_ecdict" ||
  entry.source_id === "free_ecdict_zh" ||
  asRecord(entry.metadata).source === "ecdict";

const parseEcdictPosPrefixedDefinition = (text?: string) => {
  const value = nonEmptyString(text);
  if (!value) return null;

  const match = value.match(ECDICT_POS_PREFIX_RE);
  if (!match) return null;

  const prefix = match[1]?.toLowerCase();
  const body = nonEmptyString(match[2]);
  if (!prefix || !body || !ECDICT_POS_LABELS[prefix]) return null;

  const hasDot = value.slice(0, match[1].length + 1).includes(".");
  if (!hasDot && !ECDICT_SPACE_ONLY_POS_PREFIXES.has(prefix)) return null;

  return {
    partOfSpeech: ECDICT_POS_LABELS[prefix],
    text: body,
  };
};

const cleanEcdictDefinitionText = (
  text: string,
  stripEcdictPosPrefix: boolean,
) =>
  stripEcdictPosPrefix
    ? parseEcdictPosPrefixedDefinition(text)?.text || text
    : text;

const toDisplayAudio = (
  audio: unknown,
  fallbackLabel?: string,
): DictionaryDisplayAudio | undefined => {
  const item = asRecord(audio);
  const apiUrl = nonEmptyString(item.api_url);
  const originalPath = nonEmptyString(item.original_path);
  const mediaType = nonEmptyString(item.media_type);
  const label =
    nonEmptyString(item.label) || nonEmptyString(item.role) || fallbackLabel;

  if (!apiUrl && !originalPath) {
    return undefined;
  }

  return {
    label,
    api_url: apiUrl,
    original_path: originalPath,
    media_type: mediaType,
  };
};

const toDisplayDefinitions = (
  definitions: unknown,
  options: { stripEcdictPosPrefix?: boolean; explanationLocale?: string } = {},
): DictionaryDisplayDefinition[] =>
  asArray(definitions)
    .map((definition) => {
      const item = asRecord(definition);
      const text = nonEmptyString(item.text);
      if (!text) return null;
      return {
        text: cleanEcdictDefinitionText(
          text,
          Boolean(options.stripEcdictPosPrefix),
        ),
        translation: firstText(
          selectDictionaryTranslations(
            item.translations,
            options.explanationLocale,
          ),
        ),
        language: nonEmptyString(item.language),
        labels: compactStrings(asArray(item.labels)),
      };
    })
    .filter(Boolean) as DictionaryDisplayDefinition[];

const getPrimaryDefinition = (
  definitions: DictionaryDisplayDefinition[],
): string | undefined =>
  firstText(definitions.map((definition) => definition.text));

const getTranslations = (
  translations: unknown,
  definitions: DictionaryDisplayDefinition[],
  explanationLocale = "en-US",
): string[] =>
  compactStrings([
    ...selectDictionaryTranslations(translations, explanationLocale),
    ...definitions.map((definition) => definition.translation),
  ]);

const toDisplayExamples = (
  examples: unknown,
  explanationLocale = "en-US",
): DictionaryDisplayExample[] =>
  asArray(examples)
    .map((example) => {
      const item = asRecord(example);
      const metadata = asRecord(item.metadata);
      const text = nonEmptyString(item.text);
      const translation = firstText(
        selectDictionaryTranslations(item.translations, explanationLocale),
      );
      const audio =
        toDisplayAudio(item.audio) ||
        toDisplayAudio(
          {
            api_url: item.audio_url,
            original_path: item.audio_original_path,
            media_type: item.audio_media_type,
          },
          "Example audio",
        );
      if (!text && !translation) return null;
      return {
        text,
        translation,
        source: nonEmptyString(item.source),
        grammar_pattern:
          nonEmptyString(item.grammar_pattern) ||
          nonEmptyString(metadata.grammar_pattern),
        audio,
        labels: compactStrings(asArray(item.labels)),
      };
    })
    .filter(Boolean) as DictionaryDisplayExample[];

const toDisplayRelatedTerms = (
  terms: unknown,
  explanationLocale = "en-US",
): DictionaryDisplayRelatedTerm[] =>
  asArray(terms)
    .map((term) => {
      const item = asRecord(term);
      const text = nonEmptyString(item.term) || nonEmptyString(item.word);
      if (!text) return null;
      return {
        term: text,
        relation: nonEmptyString(item.relation),
        definition: nonEmptyString(item.definition),
        translation: firstText(
          selectDictionaryTranslations(
            item.definition_translations,
            explanationLocale,
          ),
        ),
        labels: compactStrings(asArray(item.labels)),
      };
    })
    .filter(Boolean) as DictionaryDisplayRelatedTerm[];

const toDisplayLinks = (
  links: unknown,
  explanationLocale = "en-US",
): DictionaryDisplayLink[] =>
  asArray(links)
    .map((link) => {
      const item = asRecord(link);
      const target = nonEmptyString(item.target);
      const href = nonEmptyString(item.href);
      const label =
        firstText(
          selectDictionaryTranslations(
            item.label_translations,
            explanationLocale,
          ),
        ) || nonEmptyString(item.label);
      const sourceText = nonEmptyString(item.source_text);
      if (!target && !href && !label && !sourceText) return null;
      return {
        type: nonEmptyString(item.type),
        label,
        target,
        href,
        relation: nonEmptyString(item.relation),
        source_text: sourceText,
      };
    })
    .filter(Boolean) as DictionaryDisplayLink[];

const toDisplayAssets = (
  assets: unknown,
  explanationLocale = "en-US",
): DictionaryDisplayAsset[] =>
  asArray(assets)
    .map((asset) => {
      const item = asRecord(asset);
      const apiUrl = nonEmptyString(item.api_url);
      const originalPath = nonEmptyString(item.original_path);
      const caption =
        firstText(
          selectDictionaryTranslations(
            item.caption_translations,
            explanationLocale,
          ),
        ) || nonEmptyString(item.caption);
      if (!apiUrl && !originalPath && !caption) return null;
      return {
        type: nonEmptyString(item.type),
        role: nonEmptyString(item.role),
        original_path: originalPath,
        api_url: apiUrl,
        media_type: nonEmptyString(item.media_type),
        caption,
        labels: compactStrings(asArray(item.labels)),
      };
    })
    .filter(Boolean) as DictionaryDisplayAsset[];

const toDisplayPhrases = (
  phrases: unknown,
  explanationLocale = "en-US",
): DictionaryDisplayPhrase[] =>
  asArray(phrases)
    .map((phrase) => {
      if (typeof phrase === "string") {
        return {
          phrase,
          type: "phrase",
          definition: undefined,
          primaryTranslation: undefined,
          definitions: [],
          translations: [],
          examples: [],
          labels: [],
        };
      }

      const item = asRecord(phrase);
      const definitions = toDisplayDefinitions(item.definitions, {
        explanationLocale,
      });
      const translations = getTranslations(
        item.translations,
        definitions,
        explanationLocale,
      );
      const phraseText = nonEmptyString(item.phrase);
      const definition =
        nonEmptyString(item.definition) ||
        getPrimaryDefinition(definitions) ||
        (phraseText ? undefined : firstText(translations));
      const primaryTranslation = firstText(translations);

      if (!phraseText && !definition && !primaryTranslation) return null;

      return {
        phrase: phraseText,
        type: nonEmptyString(item.type),
        definition,
        primaryTranslation,
        definitions,
        translations,
        examples: toDisplayExamples(item.examples, explanationLocale),
        labels: compactStrings(asArray(item.labels)),
      };
    })
    .filter(Boolean) as DictionaryDisplayPhrase[];

const getDomain = (sense: Record<string, any>): string | undefined => {
  const metadata = asRecord(sense.metadata);
  return (
    nonEmptyString(sense.domain) ||
    nonEmptyString(metadata.domain) ||
    nonEmptyString(metadata.topic)
  );
};

const getNote = (
  sense: Record<string, any>,
  explanationLocale: string,
): {
  text?: string;
  translation?: string;
  examples: DictionaryDisplayExample[];
} => {
  const metadata = asRecord(sense.metadata);
  const structuredNote = asRecord(sense.note);
  return {
    text:
      nonEmptyString(structuredNote.text) ||
      nonEmptyString(sense.note) ||
      nonEmptyString(metadata.note) ||
      nonEmptyString(metadata.usage_note),
    translation: firstText(
      selectDictionaryTranslations(
        structuredNote.translations,
        explanationLocale,
      ),
    ),
    examples: toDisplayExamples(structuredNote.examples, explanationLocale),
  };
};

const toDisplaySenses = (
  entry: Record<string, any>,
  explanationLocale: string,
): DictionaryDisplaySense[] => {
  const stripEcdictPosPrefix = isEcdictEntry(entry);
  const senses = asArray(entry.senses);
  if (senses.length > 0) {
    return senses.map((rawSense, index) => {
      const sense = asRecord(rawSense);
      const rawPrimaryDefinition =
        nonEmptyString(sense.definition) ||
        nonEmptyString(asRecord(asArray(sense.definitions)[0]).text);
      const ecdictPrefix = stripEcdictPosPrefix
        ? parseEcdictPosPrefixedDefinition(rawPrimaryDefinition)
        : null;
      const definitions = toDisplayDefinitions(sense.definitions, {
        stripEcdictPosPrefix,
        explanationLocale,
      });
      const translations = getTranslations(
        sense.translations,
        definitions,
        explanationLocale,
      );
      const primaryTranslation = firstText(translations);
      const senseDefinition = nonEmptyString(sense.definition);
      const primaryDefinition =
        (senseDefinition
          ? cleanEcdictDefinitionText(senseDefinition, stripEcdictPosPrefix)
          : undefined) ||
        getPrimaryDefinition(definitions) ||
        primaryTranslation;
      const relatedTerms = toDisplayRelatedTerms(
        sense.related_terms,
        explanationLocale,
      );
      const note = getNote(sense, explanationLocale);

      return {
        index: sense.index ?? index + 1,
        grammar:
          firstText(
            selectDictionaryTranslations(
              sense.grammar_translations,
              explanationLocale,
            ),
          ) || nonEmptyString(sense.grammar),
        part_of_speech:
          nonEmptyString(sense.part_of_speech) || ecdictPrefix?.partOfSpeech,
        domain: getDomain(sense),
        definition: primaryDefinition,
        primaryTranslation:
          primaryTranslation && primaryTranslation !== primaryDefinition
            ? primaryTranslation
            : undefined,
        definitions,
        translations,
        examples: toDisplayExamples(sense.examples, explanationLocale),
        synonyms: compactStrings([
          ...asArray(sense.synonyms),
          ...relatedTerms
            .filter((term) => term.relation === "synonym")
            .map((term) => term.term),
        ]),
        related_terms: relatedTerms,
        labels: compactStrings(asArray(sense.labels)),
        tags: compactStrings(asArray(sense.tags)),
        note: note.text,
        note_translation: note.translation,
        note_examples: [
          ...note.examples,
          ...toDisplayExamples(sense.note_examples, explanationLocale),
        ],
        collocations: toDisplayPhrases(sense.collocations, explanationLocale),
      };
    });
  }

  const definitions = toDisplayDefinitions(entry.definitions, {
    stripEcdictPosPrefix,
    explanationLocale,
  });
  const translations = getTranslations(
    entry.translations,
    definitions,
    explanationLocale,
  );
  const examples = toDisplayExamples(entry.examples, explanationLocale);
  if (definitions.length > 0) {
    return definitions.map((definition, index) => ({
      index: index + 1,
      definition: definition.text,
      primaryTranslation: definition.translation,
      definitions: [definition],
      translations: definition.translation ? [definition.translation] : [],
      examples,
      synonyms: [],
      related_terms: [],
      labels: definition.labels,
      tags: compactStrings(asArray(entry.tags)),
      note_examples: [],
      collocations: [],
    }));
  }

  if (translations.length > 0) {
    return [
      {
        index: 1,
        definition: translations.join("; "),
        definitions: [],
        translations,
        examples,
        synonyms: [],
        related_terms: [],
        labels: compactStrings(asArray(entry.labels)),
        tags: compactStrings(asArray(entry.tags)),
        note_examples: [],
        collocations: [],
      },
    ];
  }

  return [];
};

const toDisplayInflections = (forms: unknown): DictionaryDisplayInflection[] =>
  asArray(forms)
    .map((form) => {
      if (typeof form === "string") {
        return { form, label: undefined, tags: [] };
      }
      const item = asRecord(form);
      return {
        form: nonEmptyString(item.form),
        label: nonEmptyString(item.label),
        tags: compactStrings(asArray(item.tags)),
        audio: toDisplayAudio(item.audio),
      };
    })
    .filter((form) => Boolean(form.form));

const irregularPluralLemmas = new Map([
  ["men", "man"],
  ["women", "woman"],
  ["feet", "foot"],
  ["teeth", "tooth"],
  ["oxen", "ox"],
  ["mice", "mouse"],
  ["geese", "goose"],
]);

// Previously shipped ECDICT packages expose raw exchange relations as words
// and sometimes append another "s" to a plural. Keep cached entries usable.
function displayInflections(entry: Record<string, any>) {
  const forms = entry.inflections;
  if (typeof forms === "string") return forms;
  const source = Array.isArray(forms) ? forms : entry.forms;
  if (!isEcdictEntry(entry)) {
    return Array.isArray(forms) ? forms : toDisplayInflections(source);
  }
  const items = toDisplayInflections(source);
  const headword =
    nonEmptyString(entry.headword) || nonEmptyString(entry.word) || "";
  const word = headword.toLowerCase();
  // Relation 's' alone isn't reliable (e.g. stamen → stamens). Require a
  // known lemma pair for irregulars, and leave capitalized acronyms alone.
  const lemma = word.endsWith("children")
    ? word.slice(0, -3)
    : irregularPluralLemmas.get(word);
  const rejectExtraS =
    /[a-z]s$/.test(headword) ||
    (lemma &&
      items.some(
        (item) => item.label === "lemma" && item.form?.toLowerCase() === lemma,
      ));
  const coded = (label?: string) =>
    label === "b" || label === "f" || label === "z";
  return items
    .filter((item) => {
      if (item.label === "exchange relation") return false;
      if (
        rejectExtraS &&
        item.label === "plural" &&
        item.form?.toLowerCase() === word + "s"
      )
        return false;
      // Some raw codes duplicate a named form. Others are the only spelling.
      return (
        !coded(item.label) ||
        !items.some((other) => other.form === item.form && !coded(other.label))
      );
    })
    .map((item) => ({
      ...item,
      label: coded(item.label) ? undefined : item.label,
      tags: item.tags.filter((tag) => !/^[pdi3srt01bfz]$/.test(tag)),
    }));
}

const toTopLevelAudio = (
  entry: Record<string, any>,
): DictionaryDisplayAudio[] => {
  const pronunciationAudio = asArray(entry.pronunciations)
    .map((pronunciation) => {
      const item = asRecord(pronunciation);
      const region = nonEmptyString(item.region);
      const label = region ? `${region.toUpperCase()} audio` : "Pronunciation";
      return toDisplayAudio(item.audio, label);
    })
    .filter(Boolean) as DictionaryDisplayAudio[];

  const entryAudio = asArray(entry.audio)
    .map((audio) => toDisplayAudio(audio, "Audio"))
    .filter(Boolean) as DictionaryDisplayAudio[];

  const legacyAudio = [
    toDisplayAudio(entry.audio_uk, "UK audio"),
    toDisplayAudio(entry.audio_us, "US audio"),
  ].filter(Boolean) as DictionaryDisplayAudio[];

  const seen = new Set<string>();
  const result: DictionaryDisplayAudio[] = [];
  for (const audio of [...pronunciationAudio, ...entryAudio, ...legacyAudio]) {
    const key =
      `${audio.api_url || ""}|${audio.original_path || ""}` ||
      audio.label ||
      `audio:${result.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(audio);
  }
  return result;
};

export const toDictionaryDisplayEntry = (
  rawEntry: unknown,
  explanationLocale = "en-US",
  allowPronunciation = true,
): DictionaryDisplayEntry | null => {
  if (!rawEntry) return null;

  const entry = asRecord(rawEntry);
  const pronunciations = asArray(entry.pronunciations);
  const ukPronunciation = pronunciations.find(
    (item) => String(asRecord(item).region || "").toLowerCase() === "uk",
  );
  const usPronunciation = pronunciations.find(
    (item) => String(asRecord(item).region || "").toLowerCase() === "us",
  );
  const primaryPronunciation = asRecord(pronunciations[0]);
  const ukPronunciationRecord = asRecord(ukPronunciation);
  const usPronunciationRecord = asRecord(usPronunciation);
  const senses = toDisplaySenses(entry, explanationLocale);
  const definitions = toDisplayDefinitions(entry.definitions, {
    stripEcdictPosPrefix: isEcdictEntry(entry),
    explanationLocale,
  });
  const translations = getTranslations(
    entry.translations,
    definitions,
    explanationLocale,
  );
  const phrases = toDisplayPhrases(entry.phrases, explanationLocale);
  const phrasalVerbs = [
    ...toDisplayPhrases(entry.phrasal_verbs, explanationLocale),
    ...phrases.filter((phrase) => phrase.type === "phrasal_verb"),
  ];
  const collocations = [
    ...toDisplayPhrases(entry.collocations, explanationLocale),
    ...senses.flatMap((sense) => sense.collocations),
  ];
  const audio = toTopLevelAudio(entry);

  const display: DictionaryDisplayEntry = {
    source_id: nonEmptyString(entry.source_id),
    word: nonEmptyString(entry.word),
    headword: nonEmptyString(entry.headword) || nonEmptyString(entry.word),
    homnum: entry.homnum,
    part_of_speech:
      nonEmptyString(entry.part_of_speech) ||
      senses.find((sense) => sense.part_of_speech)?.part_of_speech,
    pronunciation:
      nonEmptyString(entry.pronunciation) ||
      nonEmptyString(primaryPronunciation.value),
    pronunciation_uk:
      nonEmptyString(entry.pronunciation_uk) ||
      nonEmptyString(ukPronunciationRecord.value),
    pronunciation_us:
      nonEmptyString(entry.pronunciation_us) ||
      nonEmptyString(usPronunciationRecord.value),
    audio_uk:
      toDisplayAudio(entry.audio_uk) ||
      toDisplayAudio(ukPronunciationRecord.audio),
    audio_us:
      toDisplayAudio(entry.audio_us) ||
      toDisplayAudio(usPronunciationRecord.audio),
    audio,
    frequency:
      typeof entry.frequency === "number" ? entry.frequency : undefined,
    inflections: displayInflections(entry),
    senses,
    definitions,
    translations,
    tags: compactStrings(asArray(entry.tags)),
    labels: compactStrings(asArray(entry.labels)),
    phrasal_verbs: phrasalVerbs,
    phrases: phrases.filter((phrase) => phrase.type !== "phrasal_verb"),
    idioms: toDisplayPhrases(entry.idioms, explanationLocale),
    collocations,
    related_terms: toDisplayRelatedTerms(
      entry.related_terms,
      explanationLocale,
    ),
    links: toDisplayLinks(entry.links, explanationLocale),
    assets: toDisplayAssets(entry.assets, explanationLocale),
    etymology: undefined,
    verb_table: entry.verb_table,
    thesaurus: entry.thesaurus,
    extra_examples: toDisplayExamples(
      entry.extra_examples || entry.examples,
      explanationLocale,
    ),
    metadata: asRecord(entry.metadata),
  };
  if (!allowPronunciation) {
    // Edit only the fresh display projection; cached source data is immutable.
    display.audio = [];
    display.audio_uk = display.audio_us = undefined;
    display.pronunciation =
      display.pronunciation_uk =
      display.pronunciation_us =
        undefined;
    display.assets = display.assets.filter(
      (asset) =>
        asset.type !== "audio" && !asset.media_type?.startsWith("audio/"),
    );
    if (Array.isArray(display.inflections)) {
      display.inflections = display.inflections.map((form) => ({
        ...form,
        audio: undefined,
      }));
    }
    for (const example of display.extra_examples) example.audio = undefined;
    for (const sense of display.senses) {
      for (const example of [...sense.examples, ...sense.note_examples])
        example.audio = undefined;
    }
    for (const phrase of [
      ...phrases,
      ...phrasalVerbs,
      ...display.idioms,
      ...collocations,
    ]) {
      for (const example of phrase.examples) example.audio = undefined;
    }
  }
  return display;
};
