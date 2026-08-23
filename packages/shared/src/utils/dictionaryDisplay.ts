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
  definition_cn?: string;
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
  definition_cn?: string;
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
  options: { stripEcdictPosPrefix?: boolean } = {},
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
        translation: nonEmptyString(item.translation),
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
): string[] =>
  compactStrings([
    ...asArray(translations),
    ...definitions.map((definition) => definition.translation),
  ]);

const toDisplayExamples = (examples: unknown): DictionaryDisplayExample[] =>
  asArray(examples)
    .map((example) => {
      const item = asRecord(example);
      const metadata = asRecord(item.metadata);
      const text = nonEmptyString(item.text);
      const translation = nonEmptyString(item.translation);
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
        translation: nonEmptyString(item.translation),
        labels: compactStrings(asArray(item.labels)),
      };
    })
    .filter(Boolean) as DictionaryDisplayRelatedTerm[];

const toDisplayLinks = (links: unknown): DictionaryDisplayLink[] =>
  asArray(links)
    .map((link) => {
      const item = asRecord(link);
      const target = nonEmptyString(item.target);
      const href = nonEmptyString(item.href);
      const label = nonEmptyString(item.label);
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

const toDisplayAssets = (assets: unknown): DictionaryDisplayAsset[] =>
  asArray(assets)
    .map((asset) => {
      const item = asRecord(asset);
      const apiUrl = nonEmptyString(item.api_url);
      const originalPath = nonEmptyString(item.original_path);
      const caption = nonEmptyString(item.caption);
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

const toDisplayPhrases = (phrases: unknown): DictionaryDisplayPhrase[] =>
  asArray(phrases)
    .map((phrase) => {
      if (typeof phrase === "string") {
        return {
          phrase,
          type: "phrase",
          definition: undefined,
          definition_cn: undefined,
          definitions: [],
          translations: [],
          examples: [],
          labels: [],
        };
      }

      const item = asRecord(phrase);
      const definitions = toDisplayDefinitions(item.definitions);
      const translations = getTranslations(item.translations, definitions);
      const phraseText = nonEmptyString(item.phrase);
      const definition =
        nonEmptyString(item.definition) ||
        getPrimaryDefinition(definitions) ||
        (phraseText ? undefined : firstText(translations));
      const definitionCn =
        nonEmptyString(item.definition_cn) || firstText(translations);

      if (!phraseText && !definition && !definitionCn) return null;

      return {
        phrase: phraseText,
        type: nonEmptyString(item.type),
        definition,
        definition_cn: definitionCn,
        definitions,
        translations,
        examples: toDisplayExamples(item.examples),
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
    translation:
      nonEmptyString(structuredNote.translation) ||
      nonEmptyString(sense.note_translation) ||
      nonEmptyString(metadata.note_translation),
    examples: toDisplayExamples(structuredNote.examples),
  };
};

const toDisplaySenses = (
  entry: Record<string, any>,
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
      });
      const translations = getTranslations(sense.translations, definitions);
      const primaryTranslation =
        nonEmptyString(sense.definition_cn) || firstText(translations);
      const senseDefinition = nonEmptyString(sense.definition);
      const primaryDefinition =
        (senseDefinition
          ? cleanEcdictDefinitionText(senseDefinition, stripEcdictPosPrefix)
          : undefined) ||
        getPrimaryDefinition(definitions) ||
        primaryTranslation;
      const relatedTerms = toDisplayRelatedTerms(sense.related_terms);
      const note = getNote(sense);

      return {
        index: sense.index ?? index + 1,
        grammar: nonEmptyString(sense.grammar),
        part_of_speech:
          nonEmptyString(sense.part_of_speech) || ecdictPrefix?.partOfSpeech,
        domain: getDomain(sense),
        definition: primaryDefinition,
        definition_cn:
          primaryTranslation && primaryTranslation !== primaryDefinition
            ? primaryTranslation
            : undefined,
        definitions,
        translations,
        examples: toDisplayExamples(sense.examples),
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
          ...toDisplayExamples(sense.note_examples),
        ],
        collocations: toDisplayPhrases(sense.collocations),
      };
    });
  }

  const definitions = toDisplayDefinitions(entry.definitions, {
    stripEcdictPosPrefix,
  });
  const translations = getTranslations(entry.translations, definitions);
  const examples = toDisplayExamples(entry.examples);
  if (definitions.length > 0) {
    return definitions.map((definition, index) => ({
      index: index + 1,
      definition: definition.text,
      definition_cn: definition.translation,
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
  const senses = toDisplaySenses(entry);
  const definitions = toDisplayDefinitions(entry.definitions, {
    stripEcdictPosPrefix: isEcdictEntry(entry),
  });
  const translations = getTranslations(entry.translations, definitions);
  const phrases = toDisplayPhrases(entry.phrases);
  const phrasalVerbs = [
    ...toDisplayPhrases(entry.phrasal_verbs),
    ...phrases.filter((phrase) => phrase.type === "phrasal_verb"),
  ];
  const collocations = [
    ...toDisplayPhrases(entry.collocations),
    ...senses.flatMap((sense) => sense.collocations),
  ];
  const audio = toTopLevelAudio(entry);

  return {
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
    inflections:
      Array.isArray(entry.inflections) || typeof entry.inflections === "string"
        ? entry.inflections
        : toDisplayInflections(entry.forms),
    senses,
    definitions,
    translations,
    tags: compactStrings(asArray(entry.tags)),
    labels: compactStrings(asArray(entry.labels)),
    phrasal_verbs: phrasalVerbs,
    phrases: phrases.filter((phrase) => phrase.type !== "phrasal_verb"),
    idioms: toDisplayPhrases(entry.idioms),
    collocations,
    related_terms: toDisplayRelatedTerms(entry.related_terms),
    links: toDisplayLinks(entry.links),
    assets: toDisplayAssets(entry.assets),
    etymology: entry.etymology,
    verb_table: entry.verb_table,
    thesaurus: entry.thesaurus,
    extra_examples: toDisplayExamples(entry.extra_examples || entry.examples),
    metadata: asRecord(entry.metadata),
  };
};
