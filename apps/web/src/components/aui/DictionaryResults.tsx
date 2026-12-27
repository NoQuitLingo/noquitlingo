/**
 * DictionaryResults - AUI Component for displaying parsed dictionary data
 *
 * Displays structured LDOCE/Collins dictionary entries with:
 * - Headword, pronunciation, part of speech
 * - Senses with definitions and examples
 * - Phrasal verbs
 * - Word Origin (Etymology)
 * - Verb Table (Conjugations)
 * - Thesaurus (Related words)
 * - Collocations
 * - Extra Examples (from corpus)
 */

import { useState, type ReactNode } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { ForwardChevronIcon } from "../ui/DirectionalIcons";
import { ChevronDown, Languages, Volume2 } from "lucide-react";
import type {
  DictionaryDisplayAsset,
  DictionaryDisplayAudio,
  DictionaryDisplayEntry,
  DictionaryDisplayExample,
  DictionaryDisplayInflection,
  DictionaryDisplayLink,
  DictionaryDisplayPhrase,
  DictionaryDisplayRelatedTerm,
  DictionaryDisplaySense,
  LookupOrigin,
} from "@noquitlingo/shared";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";

interface RevealableTranslationProps {
  text?: string;
  className?: string;
  buttonClassName?: string;
}

interface DictionaryResultsProps {
  word: string;
  source: string;
  entries?: DictionaryEntry[];
  onLookupTerm?: LookupTermHandler;
}

type LookupTermHandler = (term: string, origin?: LookupOrigin) => void;

type DictionaryInflection = Partial<DictionaryDisplayInflection> & {
  form?: string;
  label?: string;
  tags?: string[];
};
type DictionaryExample = Partial<DictionaryDisplayExample> & {
  text?: string;
  translation?: string;
  source?: string;
  grammar_pattern?: string;
  audio?: DictionaryAudio;
  audio_url?: string;
  labels?: string[];
};
type DictionaryAudio = DictionaryDisplayAudio;
type DictionaryRelatedTerm = Partial<DictionaryDisplayRelatedTerm> & {
  term: string;
  relation?: string;
  definition?: string;
  translation?: string;
  labels?: string[];
};
type DictionaryLink = Partial<DictionaryDisplayLink>;
type DictionaryAsset = Partial<DictionaryDisplayAsset> & {
  labels?: string[];
};
type DictionarySense = Partial<
  Omit<
    DictionaryDisplaySense,
    | "definitions"
    | "examples"
    | "related_terms"
    | "labels"
    | "tags"
    | "note_examples"
    | "collocations"
  >
> & {
  definitions?: Array<{ text?: string; translation?: string }>;
  examples?: DictionaryExample[];
  related_terms?: DictionaryRelatedTerm[];
  labels?: string[];
  tags?: string[];
  note_examples?: DictionaryExample[];
  collocations?: DictionaryPhrase[];
};

type DictionaryPhrase = Partial<
  Omit<DictionaryDisplayPhrase, "definitions" | "examples" | "labels">
> & {
  phrase?: string;
  type?: string;
  definition?: string;
  primaryTranslation?: string;
  definitions?: Array<{ text?: string; translation?: string }>;
  translations?: string[];
  examples?: DictionaryExample[];
  labels?: string[];
};

type DictionaryPhrasalVerb = string | DictionaryPhrase;

interface DictionaryVerbForm {
  tense?: string;
  auxiliary?: string;
  form?: string;
}

interface DictionaryThesaurusEntry {
  word?: string;
  definition?: string;
  examples?: string[];
}

type DictionaryCollocation = DictionaryPhrase & {
  pattern?: string;
  part_of_speech?: string;
  translation?: string;
};

const DICTIONARY_LIST_BATCH_SIZE = 10;

type DictionaryListType = "collocations" | "extraExamples";

type DictionaryAudioLabels = {
  uk: string;
  us: string;
  numbered: (number: number) => string;
};

type DictionaryEntry = Partial<
  Omit<
    DictionaryDisplayEntry,
    | "inflections"
    | "senses"
    | "phrasal_verbs"
    | "phrases"
    | "idioms"
    | "collocations"
    | "extra_examples"
  >
> & {
  etymology?: {
    century?: string;
    origin?: string;
    meaning?: string;
    note?: string;
  };
  verb_table?: {
    lemma?: string;
    simple_forms?: DictionaryVerbForm[];
    continuous_forms?: DictionaryVerbForm[];
  };
  thesaurus?: {
    topic?: string;
    entries?: DictionaryThesaurusEntry[];
    word_sets?: string[];
  };
  inflections?: DictionaryInflection[] | string;
  senses?: DictionarySense[];
  phrasal_verbs?: DictionaryPhrasalVerb[];
  collocations?: DictionaryCollocation[];
  phrases?: DictionaryPhrase[];
  idioms?: DictionaryPhrase[];
  extra_examples?: DictionaryExample[];
};

const labelText = (value?: string) => (value || "").replace(/_/g, " ");

const uniqueLabels = (values: Array<string | undefined>) =>
  Array.from(new Set(values.filter(Boolean) as string[]));

const getPhraseDefinition = (
  phrase: DictionaryPhrase | DictionaryPhrasalVerb,
) => {
  if (typeof phrase === "string") return undefined;
  return (
    phrase.definition || phrase.definitions?.find((item) => item.text)?.text
  );
};

const getPhraseTranslation = (
  phrase: DictionaryPhrase | DictionaryPhrasalVerb,
) => {
  if (typeof phrase === "string") return undefined;
  return (
    phrase.primaryTranslation ||
    phrase.translations?.find(Boolean) ||
    phrase.definitions?.find((item) => item.translation)?.translation
  );
};

const CJK_CHARACTER_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const CJK_TRANSLATION_PREFIX_PATTERN = /[\s〔【（(]/;

const firstNonEmptyText = (values: Array<string | undefined>) =>
  values.map((value) => value?.trim()).find(Boolean);

const splitEmbeddedCjkTranslation = (rawText?: string) => {
  const text = rawText?.trim() || "";
  const firstCjkIndex = text.search(CJK_CHARACTER_PATTERN);
  let splitIndex = firstCjkIndex;

  if (firstCjkIndex > 0) {
    while (
      splitIndex > 0 &&
      CJK_TRANSLATION_PREFIX_PATTERN.test(text[splitIndex - 1])
    ) {
      splitIndex -= 1;
    }
  }

  if (splitIndex <= 0) {
    return { text, translation: undefined };
  }

  return {
    text: text.slice(0, splitIndex).trim(),
    translation: text.slice(splitIndex).trim(),
  };
};

const getCollocationDisplay = (collocation: DictionaryCollocation) => {
  const embedded = splitEmbeddedCjkTranslation(
    firstNonEmptyText([collocation.pattern, collocation.phrase]),
  );
  const explicitTranslation = firstNonEmptyText([
    collocation.translation,
    collocation.primaryTranslation,
    ...(collocation.translations || []),
    ...(collocation.definitions || []).map(
      (definition) => definition.translation,
    ),
  ]);

  return {
    pattern: embedded.text,
    translation: explicitTranslation || embedded.translation,
  };
};

const getExampleDisplay = (example: DictionaryExample) => {
  const embedded = splitEmbeddedCjkTranslation(example.text);
  return {
    text: embedded.text,
    translation: example.translation?.trim() || embedded.translation,
  };
};

const getLookupTerm = (value?: string | null) => {
  const text = (value || "").trim();
  return text || undefined;
};

const LookupTermButton = ({
  term,
  origin,
  children,
  className,
  onLookupTerm,
}: {
  term?: string;
  origin?: LookupOrigin;
  children: ReactNode;
  className?: string;
  onLookupTerm?: LookupTermHandler;
}) => {
  const { t } = useI18n();
  const lookupTerm = getLookupTerm(term);
  if (!lookupTerm || !onLookupTerm) {
    return <span className={className}>{children}</span>;
  }

  return (
    <button
      type="button"
      className={`${className || ""} cursor-pointer rounded-sm text-start underline-offset-2 hover:underline focus:outline-none focus:ring-2 focus:ring-action-primary-bg/40`}
      aria-label={t("dictionary:actions.lookUp", { term: lookupTerm })}
      onClick={() => onLookupTerm(lookupTerm, origin)}
    >
      {children}
    </button>
  );
};

const imageResourceExtensions = /\.(gif|jpe?g|png|svg|webp)(?:$|[?#])/i;

const assetPath = (asset: DictionaryAsset) =>
  [asset.original_path, asset.api_url].filter(Boolean).join(" ");

const isDictionaryUiImageAsset = (asset: DictionaryAsset) => {
  const path = assetPath(asset).toLowerCase();
  const basename = path
    .split(/[?#]/, 1)[0]
    .split(/[\\/]/)
    .filter(Boolean)
    .pop();
  return (
    Boolean(basename?.match(/^spkr[_-]?[a-z0-9-]*\.(gif|png|svg|webp)$/)) ||
    path.includes("/img/spkr_")
  );
};

const isImageAsset = (asset: DictionaryAsset) => {
  const type = asset.type?.toLowerCase();
  const mediaType = asset.media_type?.toLowerCase();
  return (
    !isDictionaryUiImageAsset(asset) &&
    (type === "image" ||
      mediaType?.startsWith("image/") === true ||
      imageResourceExtensions.test(asset.api_url || "") ||
      imageResourceExtensions.test(asset.original_path || ""))
  );
};

const safeDecodeURIComponent = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const resourceIdentity = (value?: string) => {
  const text = (value || "").trim();
  if (!text) return undefined;

  const query = text.split("?", 2)[1]?.split("#", 1)[0];
  if (query) {
    const path = new URLSearchParams(query).get("path");
    if (path) {
      return safeDecodeURIComponent(path).replace(/\\/g, "/").toLowerCase();
    }
  }

  const withoutHash = text.split("#", 1)[0];
  const withoutQuery = withoutHash.split("?", 1)[0];
  const soundPath = withoutQuery.replace(/^sound:\/\//i, "");
  const assetsMarker = "/assets/";
  const assetsIndex = soundPath.toLowerCase().indexOf(assetsMarker);
  const normalized =
    assetsIndex >= 0
      ? soundPath.slice(assetsIndex + assetsMarker.length)
      : soundPath;

  return safeDecodeURIComponent(normalized).replace(/\\/g, "/").toLowerCase();
};

const audioKey = (audio: DictionaryAudio) =>
  resourceIdentity(audio.api_url) ||
  resourceIdentity(audio.original_path) ||
  audio.label ||
  "";

const playableAudioUrl = (audio: DictionaryAudio) => {
  const rawUrl =
    audio.api_url ||
    (audio.original_path?.startsWith("http") ? audio.original_path : undefined);
  return rawUrl ? resolveBackendResourceUrl(rawUrl) : undefined;
};

type AudioRegion = "uk" | "us";

const genericAudioLabelPattern = /^(audio(?:\s+\d+)?|pronunciation)$/i;

const audioMatches = (left: DictionaryAudio, right?: DictionaryAudio) => {
  if (!right) return false;
  const leftKey = audioKey(left);
  const rightKey = audioKey(right);
  return Boolean(leftKey && rightKey && leftKey === rightKey);
};

const inferAudioRegion = (audio: DictionaryAudio): AudioRegion | undefined => {
  const text = [
    audio.label,
    audio.original_path,
    audio.api_url,
    resourceIdentity(audio.api_url),
    resourceIdentity(audio.original_path),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (
    /\b(u\.?s\.?|american)\b/.test(text) ||
    text.includes("en_us") ||
    text.includes("hwd/ame") ||
    text.includes("/ame/")
  ) {
    return "us";
  }

  if (
    /\b(u\.?k\.?|british)\b/.test(text) ||
    text.includes("hwd/bre") ||
    text.includes("/bre/")
  ) {
    return "uk";
  }

  return undefined;
};

const withRegionalAudioLabel = (
  audio: DictionaryAudio,
  region: AudioRegion,
  labels: DictionaryAudioLabels,
): DictionaryAudio => {
  const label = (audio.label || "").trim();
  return {
    ...audio,
    label:
      !label || genericAudioLabelPattern.test(label) ? labels[region] : label,
  };
};

const getEntryAudio = (
  entry: DictionaryEntry,
  labels: DictionaryAudioLabels,
): DictionaryAudio[] => {
  const explicitAudio: DictionaryAudio[] = [];
  const addAudio = (
    audio: DictionaryAudio | undefined,
    fallbackLabel: string,
  ) => {
    if (!audio?.api_url && !audio?.original_path) return;
    explicitAudio.push({ ...audio, label: audio.label || fallbackLabel });
  };

  addAudio(entry.audio_uk, labels.uk);
  addAudio(entry.audio_us, labels.us);

  const entryAudio = entry.audio as unknown;
  if (Array.isArray(entryAudio)) {
    entryAudio.forEach((audio, index) =>
      addAudio(audio as DictionaryAudio, labels.numbered(index + 1)),
    );
  } else if (entryAudio && typeof entryAudio === "object") {
    const ldoceAudio = entryAudio as { bre_url?: string; ame_url?: string };
    addAudio({ api_url: ldoceAudio.bre_url }, labels.uk);
    addAudio({ api_url: ldoceAudio.ame_url }, labels.us);
  }

  const seen = new Set<string>();
  return explicitAudio.filter((audio) => {
    const key = audioKey(audio);
    if (!playableAudioUrl(audio) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const getRegionalEntryAudio = (
  entry: DictionaryEntry,
  labels: DictionaryAudioLabels,
) => {
  const grouped: {
    uk?: DictionaryAudio;
    us?: DictionaryAudio;
    other: DictionaryAudio[];
  } = { other: [] };

  for (const audio of getEntryAudio(entry, labels)) {
    const region = audioMatches(audio, entry.audio_uk)
      ? "uk"
      : audioMatches(audio, entry.audio_us)
        ? "us"
        : inferAudioRegion(audio);

    if (region === "uk" && !grouped.uk) {
      grouped.uk = withRegionalAudioLabel(audio, "uk", labels);
      continue;
    }

    if (region === "us" && !grouped.us) {
      grouped.us = withRegionalAudioLabel(audio, "us", labels);
      continue;
    }

    grouped.other.push(audio);
  }

  return grouped;
};

const cleanPronunciation = (value?: string) => {
  const text = (value || "").trim().replace(/^\/+|\/+$/g, "");
  return text || undefined;
};

const isSamePronunciation = (left?: string, right?: string) =>
  Boolean(
    cleanPronunciation(left) &&
    cleanPronunciation(left) === cleanPronunciation(right),
  );

const getStandalonePronunciation = (entry: DictionaryEntry) => {
  if (
    !entry.pronunciation ||
    isSamePronunciation(entry.pronunciation, entry.pronunciation_uk) ||
    isSamePronunciation(entry.pronunciation, entry.pronunciation_us)
  ) {
    return undefined;
  }
  return entry.pronunciation;
};

const playAudioUrl = (url?: string) => {
  if (!url || typeof Audio === "undefined") return;
  const audio = new Audio(url);
  void audio.play().catch(() => undefined);
};

const AudioIconButton = ({
  audio,
  label,
  className = "",
}: {
  audio?: DictionaryAudio;
  label: string;
  className?: string;
}) => {
  const { t } = useI18n();
  const url = audio ? playableAudioUrl(audio) : undefined;
  if (!url) return null;

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        playAudioUrl(url);
      }}
      aria-label={t("dictionary:actions.playAudio", { label })}
      className={`inline-flex h-6 w-6 items-center justify-center rounded-full border border-action-primary-bg/25 bg-action-primary-bg/10 text-action-primary-bg transition-colors hover:bg-action-primary-bg/15 disabled:cursor-default disabled:opacity-60 ${className}`}
      title={[label, audio?.original_path || audio?.media_type]
        .filter(Boolean)
        .join(" - ")}
    >
      <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
};

const PronunciationLine = ({
  marker,
  pronunciation,
  audio,
  audioLabel,
}: {
  marker?: string;
  pronunciation?: string;
  audio?: DictionaryAudio;
  audioLabel: string;
}) => {
  const value = cleanPronunciation(pronunciation);
  if (!value && !audio) return null;

  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-text-secondary">
      {marker && (
        <span className="font-sans text-xs font-semibold uppercase tracking-wide text-text-muted">
          {marker}
        </span>
      )}
      {value && <span className="font-mono">/{value}/</span>}
      <AudioIconButton audio={audio} label={audio?.label || audioLabel} />
    </span>
  );
};

const EntryPronunciations = ({ entry }: { entry: DictionaryEntry }) => {
  const { t, formatter } = useI18n();
  const audio = getRegionalEntryAudio(entry, {
    uk: t("dictionary:audio.uk"),
    us: t("dictionary:audio.us"),
    numbered: (number) =>
      t("dictionary:audio.numbered", {
        formattedNumber: formatter.formatNumber(number),
      }),
  });
  const standalonePronunciation = getStandalonePronunciation(entry);
  const hasRegionalPronunciation = Boolean(
    entry.pronunciation_uk || entry.pronunciation_us || audio.uk || audio.us,
  );
  const genericAudio = hasRegionalPronunciation ? undefined : audio.other[0];
  const extraAudio = hasRegionalPronunciation
    ? audio.other
    : audio.other.slice(1);
  const primaryPronunciation = hasRegionalPronunciation
    ? standalonePronunciation
    : standalonePronunciation || entry.pronunciation;

  if (
    !hasRegionalPronunciation &&
    !primaryPronunciation &&
    !genericAudio &&
    extraAudio.length === 0
  ) {
    return null;
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {hasRegionalPronunciation ? (
        <>
          <PronunciationLine
            marker="UK"
            pronunciation={entry.pronunciation_uk}
            audio={audio.uk}
            audioLabel={t("dictionary:audio.uk")}
          />
          <PronunciationLine
            marker="US"
            pronunciation={entry.pronunciation_us}
            audio={audio.us}
            audioLabel={t("dictionary:audio.us")}
          />
          {primaryPronunciation && (
            <PronunciationLine
              marker="IPA"
              pronunciation={primaryPronunciation}
              audio={undefined}
              audioLabel={t("dictionary:audio.pronunciation")}
            />
          )}
        </>
      ) : (
        <PronunciationLine
          pronunciation={primaryPronunciation}
          audio={genericAudio}
          audioLabel={genericAudio?.label || t("dictionary:audio.generic")}
        />
      )}

      {extraAudio.length > 0 && (
        <span className="inline-flex items-center gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            {t("dictionary:audio.generic")}
          </span>
          {extraAudio.map((item, idx) => (
            <AudioIconButton
              key={`${audioKey(item)}-${idx}`}
              audio={item}
              label={
                item.label ||
                t("dictionary:audio.numbered", {
                  formattedNumber: formatter.formatNumber(idx + 1),
                })
              }
            />
          ))}
        </span>
      )}
    </div>
  );
};

const getExampleAudio = (
  example: DictionaryExample,
  fallbackLabel: string,
): DictionaryAudio | undefined =>
  example.audio ||
  (example.audio_url
    ? { api_url: example.audio_url, label: fallbackLabel }
    : undefined);

const ExampleLine = ({
  example,
  className = "",
  separateEmbeddedTranslation = false,
}: {
  example: DictionaryExample;
  className?: string;
  separateEmbeddedTranslation?: boolean;
}) => {
  const { t } = useI18n();
  const display = separateEmbeddedTranslation
    ? getExampleDisplay(example)
    : { text: example.text, translation: example.translation };

  return (
    <div className={className}>
      {example.grammar_pattern && (
        <p className="mb-1 text-xs font-mono text-text-muted">
          {example.grammar_pattern}
        </p>
      )}
      <div className="flex items-start gap-2">
        {display.text && (
          <p className="min-w-0 flex-1 text-sm italic text-text-primary">
            {display.text}
          </p>
        )}
        <AudioIconButton
          audio={getExampleAudio(example, t("dictionary:audio.example"))}
          label={t("dictionary:audio.example")}
          className="mt-0.5 h-5 w-5 flex-none"
        />
      </div>
      <RevealableTranslation
        text={display.translation}
        buttonClassName="mt-0"
      />
    </div>
  );
};

const FieldChips = ({
  values,
  className = "mt-2",
}: {
  values: Array<string | undefined>;
  className?: string;
}) => {
  const labels = uniqueLabels(values);
  if (labels.length === 0) return null;
  return (
    <div className={`${className} flex flex-wrap gap-1.5`}>
      {labels.map((label) => (
        <span
          key={label}
          className="rounded bg-surface-raised px-1.5 py-0.5 text-xs text-text-secondary"
        >
          {labelText(label)}
        </span>
      ))}
    </div>
  );
};

const RelatedTerms = ({
  terms,
  sourceTerm,
  onLookupTerm,
}: {
  terms?: DictionaryRelatedTerm[];
  sourceTerm: string;
  onLookupTerm?: LookupTermHandler;
}) => {
  if (!terms || terms.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {terms.slice(0, 18).map((term, idx) => (
        <span
          key={`${term.relation || "related"}-${term.term}-${idx}`}
          className="rounded border border-border-subtle bg-surface-raised px-1.5 py-0.5 text-xs text-text-secondary"
          title={term.definition || term.translation || term.relation}
        >
          <LookupTermButton
            term={term.term}
            origin={{ sourceTerm, relation: term.relation || "related" }}
            onLookupTerm={onLookupTerm}
          >
            {term.relation ? `${labelText(term.relation)}: ` : ""}
            {term.term}
          </LookupTermButton>
        </span>
      ))}
    </div>
  );
};

const PhraseList = ({
  title,
  phrases,
  sourceTerm,
  relation,
  onLookupTerm,
}: {
  title: string;
  phrases?: DictionaryPhrase[];
  sourceTerm: string;
  relation: string;
  onLookupTerm?: LookupTermHandler;
}) => {
  if (!phrases || phrases.length === 0) return null;
  return (
    <div className="mt-4 border-t border-border pt-4">
      <span className="text-xs uppercase tracking-wider text-text-muted">
        {title}
      </span>
      <div className="mt-2 space-y-2">
        {phrases.slice(0, 12).map((phrase, idx) => {
          const definition = getPhraseDefinition(phrase);
          const translation = getPhraseTranslation(phrase);
          return (
            <div
              key={`${phrase.phrase || title}-${idx}`}
              className="rounded bg-surface-raised p-2"
            >
              {phrase.phrase && (
                <LookupTermButton
                  term={phrase.phrase}
                  origin={{ sourceTerm, relation }}
                  className="font-bold text-action-primary-bg"
                  onLookupTerm={onLookupTerm}
                >
                  {phrase.phrase}
                </LookupTermButton>
              )}
              {definition && (
                <span className="ms-2 text-text-primary">{definition}</span>
              )}
              <RevealableTranslation text={translation} />
              <FieldChips values={phrase.labels || []} />
              {(phrase.examples?.length || 0) > 0 && (
                <div className="mt-2 space-y-1 border-s border-border ps-3">
                  {(phrase.examples || []).slice(0, 3).map((example, exIdx) => (
                    <ExampleLine key={exIdx} example={example} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const LinksSection = ({
  links,
  sourceTerm,
  onLookupTerm,
}: {
  links?: DictionaryLink[];
  sourceTerm: string;
  onLookupTerm?: LookupTermHandler;
}) => {
  const { t } = useI18n();
  if (!links || links.length === 0) return null;
  return (
    <div className="mt-4 border-t border-border pt-4">
      <span className="text-xs uppercase tracking-wider text-text-muted">
        {t("dictionary:sections.crossReferences")}
      </span>
      <div className="mt-2 flex flex-wrap gap-2">
        {links.slice(0, 20).map((link, idx) => {
          const text =
            link.label || link.source_text || link.target || link.href;
          const lookupTerm = getLookupTerm(link.target) || getLookupTerm(text);
          if (!text) return null;
          return (
            <LookupTermButton
              key={`${text}-${idx}`}
              term={lookupTerm}
              origin={{
                sourceTerm,
                relation: link.relation || "cross_reference",
              }}
              className="rounded border border-border-subtle bg-surface-raised px-2 py-1 text-xs text-text-secondary"
              onLookupTerm={onLookupTerm}
            >
              {link.relation && link.relation !== "cross_reference"
                ? `${labelText(link.relation)}: `
                : ""}
              {text}
            </LookupTermButton>
          );
        })}
      </div>
    </div>
  );
};

const MediaSection = ({ assets }: { assets?: DictionaryAsset[] }) => {
  const { t } = useI18n();
  const mediaAssets = (assets || []).filter((asset) => isImageAsset(asset));
  if (mediaAssets.length === 0) return null;
  return (
    <div className="rounded border border-border-subtle bg-surface-raised/60 p-3">
      <div className="grid gap-2">
        {mediaAssets.slice(0, 8).map((asset, idx) => {
          const key = asset.api_url || asset.original_path || `${idx}`;
          return (
            <div
              key={`${key}-${idx}`}
              className="rounded border border-border-subtle bg-surface-raised p-2 text-xs text-text-secondary"
            >
              {asset.api_url ? (
                <img
                  src={resolveBackendResourceUrl(asset.api_url)}
                  alt={t("dictionary:media.illustrationAlt")}
                  className="max-h-40 rounded object-contain"
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const EntryInflections = ({
  inflections,
}: {
  inflections?: DictionaryInflection[] | string;
}) => {
  const { t } = useI18n();
  if (!inflections) return null;

  if (!Array.isArray(inflections)) {
    return (
      <div className="mt-2 text-sm italic text-text-muted font-serif">
        {inflections}
      </div>
    );
  }

  const items = inflections.filter(
    (inflection) => inflection.form || inflection.label || inflection.audio,
  );
  if (items.length === 0) return null;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-muted">
      <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
        {t("dictionary:sections.forms")}
      </span>
      {items.map((inflection, idx) => (
        <span
          key={`${inflection.form || inflection.label || "form"}-${idx}`}
          className="inline-flex items-center gap-1.5"
        >
          {inflection.form && (
            <span className="font-serif italic text-text-secondary">
              {inflection.form}
            </span>
          )}
          {inflection.label && (
            <span className="text-xs text-text-secondary">
              ({inflection.label})
            </span>
          )}
          {(inflection.tags?.length || 0) > 0 && (
            <span className="text-xs text-text-secondary">
              [{(inflection.tags || []).map(labelText).join(", ")}]
            </span>
          )}
          <AudioIconButton
            audio={inflection.audio}
            label={t("dictionary:audio.forForm", {
              form: inflection.form || inflection.label || "—",
            })}
            className="h-5 w-5"
          />
        </span>
      ))}
    </div>
  );
};

const EntryHeader = ({ entry }: { entry: DictionaryEntry }) => {
  const { t, formatter } = useI18n();
  return (
    <div className="px-4 py-3 bg-surface-raised border-b border-border">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold text-text-primary">{entry.headword}</span>
        {entry.homnum && (
          <span className="text-xs text-text-muted">#{entry.homnum}</span>
        )}
        {entry.frequency && (
          <span className="px-2 py-0.5 text-xs bg-status-warning-fg/20 text-status-warning-fg rounded">
            {t("dictionary:entry.frequency", {
              level:
                formatter.formatNumber(Number(entry.frequency)) ||
                String(entry.frequency),
            })}
          </span>
        )}
        {entry.part_of_speech && (
          <span className="px-2 py-0.5 text-xs bg-category-review-bg/20 text-category-review-bg rounded">
            {entry.part_of_speech}
          </span>
        )}
        <FieldChips
          values={[...(entry.labels || []), ...(entry.tags || [])]}
          className=""
        />
      </div>
      <EntryPronunciations entry={entry} />
      <EntryInflections inflections={entry.inflections} />
    </div>
  );
};

function RevealableTranslation({
  text,
  className = "mt-1",
  buttonClassName = className,
}: RevealableTranslationProps) {
  const { t } = useI18n();
  const [isVisible, setIsVisible] = useState(false);

  if (!text) return null;

  if (isVisible) {
    return (
      <p
        className={`${className} cursor-pointer text-xs text-text-muted transition-colors hover:text-text-secondary`}
        onClick={(event) => {
          event.stopPropagation();
          setIsVisible(false);
        }}
        title={t("dictionary:actions.hideTranslation")}
      >
        {text}
      </p>
    );
  }

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        setIsVisible(true);
      }}
      className={`${buttonClassName} flex items-center gap-1.5 text-xs text-text-muted transition-colors hover:text-action-primary-bg`}
    >
      <Languages size={12} aria-hidden="true" />
      <span>{t("dictionary:actions.translate")}</span>
    </button>
  );
}

const IncrementalListButton = ({
  itemType,
  totalCount,
  visibleCount,
  onShowMore,
  testId,
}: {
  itemType: DictionaryListType;
  totalCount: number;
  visibleCount: number;
  onShowMore: () => void;
  testId: string;
}) => {
  const { t, formatter } = useI18n();
  const remainingCount = Math.max(0, totalCount - visibleCount);
  if (remainingCount === 0) return null;

  const nextBatchSize = Math.min(DICTIONARY_LIST_BATCH_SIZE, remainingCount);
  const messageValues = {
    count: nextBatchSize,
    formattedCount: formatter.formatNumber(nextBatchSize),
    formattedRemainingCount: formatter.formatNumber(remainingCount),
  };
  const accessibilityLabel =
    itemType === "collocations"
      ? t("dictionary:lists.showNextCollocations", messageValues)
      : t("dictionary:lists.showNextExtraExamples", messageValues);

  return (
    <button
      type="button"
      aria-label={accessibilityLabel}
      data-testid={testId}
      onClick={onShowMore}
      className="flex w-full items-center justify-center gap-1.5 border-t border-border-subtle px-2 py-2.5 text-xs font-medium text-action-primary-bg transition-colors hover:bg-action-primary-bg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg/40"
    >
      <span>
        {t("dictionary:actions.showMoreCount", {
          formattedCount: formatter.formatNumber(nextBatchSize),
        })}
      </span>
      <span className="font-normal text-text-muted">
        {t("dictionary:lists.remaining", {
          formattedCount: formatter.formatNumber(remainingCount),
        })}
      </span>
    </button>
  );
};

const Collocations = ({
  collocations,
}: {
  collocations: DictionaryCollocation[];
}) => {
  const { t, formatter } = useI18n();
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [visibleCount, setVisibleCount] = useState(DICTIONARY_LIST_BATCH_SIZE);

  return (
    <div className="mt-4 border-t border-border pt-4">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
          {t("dictionary:sections.collocations")}
        </span>
        <span className="text-xs text-text-secondary">
          {t("dictionary:lists.count", {
            formattedCount: formatter.formatNumber(collocations.length),
          })}
        </span>
      </div>

      <div
        className="divide-y divide-border-subtle border-y border-border-subtle"
        data-testid="dictionary-collocation-list"
      >
        {collocations
          .slice(0, visibleCount)
          .map((collocation, collocationIndex) => {
            const display = getCollocationDisplay(collocation);
            const pattern =
              display.pattern ||
              t("dictionary:entry.collocationFallback", {
                formattedNumber: formatter.formatNumber(collocationIndex + 1),
              });
            const examples = Array.isArray(collocation.examples)
              ? collocation.examples
              : [];
            const hasExamples = examples.length > 0;
            const isExpanded = hasExamples && expandedIdx === collocationIndex;
            const summaryClassName = `flex w-full min-w-0 items-center gap-2 px-1 text-start ${
              display.translation ? "pb-0 pt-1.5" : "py-2.5"
            }`;
            const summaryContent = (
              <>
                <span className="min-w-0 flex-1 text-[15px] font-medium leading-5 text-text-primary">
                  {pattern}
                </span>
                {hasExamples ? (
                  <span className="flex h-6 w-6 flex-none items-center justify-center text-text-secondary transition-colors group-hover:text-text-primary">
                    {isExpanded ? (
                      <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <ForwardChevronIcon
                        className="h-4 w-4"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                ) : null}
              </>
            );

            return (
              <div
                key={`${pattern}-${collocationIndex}`}
                data-testid={`dictionary-collocation-row-${collocationIndex}`}
              >
                {hasExamples ? (
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-label={t(
                      isExpanded
                        ? "dictionary:collocation.hideExamples"
                        : "dictionary:collocation.showExamples",
                      { pattern },
                    )}
                    onClick={() =>
                      setExpandedIdx((currentIndex) =>
                        currentIndex === collocationIndex
                          ? null
                          : collocationIndex,
                      )
                    }
                    className={`group transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg/40 ${summaryClassName}`}
                  >
                    {summaryContent}
                  </button>
                ) : (
                  <div className={summaryClassName}>{summaryContent}</div>
                )}

                {display.translation ? (
                  <div
                    className="px-1 pb-2"
                    data-testid={`dictionary-collocation-translation-${collocationIndex}`}
                  >
                    <RevealableTranslation
                      text={display.translation}
                      className="mt-0.5"
                    />
                  </div>
                ) : null}

                {isExpanded ? (
                  <div
                    className="mb-2 ms-1 border-s border-action-primary-bg/25 ps-3 pe-1"
                    data-testid={`dictionary-collocation-examples-${collocationIndex}`}
                  >
                    {examples.map((example, exampleIndex) => (
                      <ExampleLine
                        key={`${pattern}-example-${exampleIndex}`}
                        example={example}
                        separateEmbeddedTranslation
                        className={
                          exampleIndex > 0
                            ? "border-t border-border-subtle py-2.5"
                            : "pb-2.5 pt-2"
                        }
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        <IncrementalListButton
          itemType="collocations"
          totalCount={collocations.length}
          visibleCount={visibleCount}
          testId="dictionary-collocation-show-more"
          onShowMore={() =>
            setVisibleCount((currentCount) =>
              Math.min(
                currentCount + DICTIONARY_LIST_BATCH_SIZE,
                collocations.length,
              ),
            )
          }
        />
      </div>
    </div>
  );
};

const ExtraExamplesSection = ({
  examples,
}: {
  examples: DictionaryExample[];
}) => {
  const { t, formatter } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(DICTIONARY_LIST_BATCH_SIZE);

  const handleToggle = () => {
    if (expanded) {
      setVisibleCount(DICTIONARY_LIST_BATCH_SIZE);
    }
    setExpanded((current) => !current);
  };

  return (
    <div className="mt-4 border-t border-border pt-4">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={handleToggle}
        className="flex items-center gap-2 text-xs uppercase tracking-wider text-text-muted transition-colors hover:text-text-primary"
      >
        <span>{expanded ? "▼" : "▶"}</span>
        <span aria-hidden="true">💬</span>
        <span>{t("dictionary:sections.extraExamples")}</span>
        <span className="text-text-secondary">
          {t("dictionary:lists.count", {
            formattedCount: formatter.formatNumber(examples.length),
          })}
        </span>
      </button>

      {expanded ? (
        <div className="mt-2 space-y-2 rounded bg-surface-raised p-3">
          {examples.slice(0, visibleCount).map((example, exampleIndex) => (
            <div
              key={exampleIndex}
              className="flex items-start gap-2"
              data-testid="dictionary-extra-example-row"
            >
              <span
                className={`rounded px-1 text-xs ${
                  example.source === "CORPUS"
                    ? "bg-status-info-fg/20 text-status-info-fg"
                    : "bg-status-warning-fg/20 text-status-warning-fg"
                }`}
              >
                {example.source === "CORPUS" ? "C" : "D"}
              </span>
              <ExampleLine example={example} className="min-w-0 flex-1" />
            </div>
          ))}
          <IncrementalListButton
            itemType="extraExamples"
            totalCount={examples.length}
            visibleCount={visibleCount}
            testId="dictionary-extra-example-show-more"
            onShowMore={() =>
              setVisibleCount((currentCount) =>
                Math.min(
                  currentCount + DICTIONARY_LIST_BATCH_SIZE,
                  examples.length,
                ),
              )
            }
          />
        </div>
      ) : null}
    </div>
  );
};

const DictionaryResults = ({
  word,
  source,
  entries = [],
  onLookupTerm,
}: DictionaryResultsProps) => {
  const { t } = useI18n();
  const [expandedSections, setExpandedSections] = useState<
    Record<string, boolean>
  >({});

  const toggleSection = (entryIdx: number, section: string) => {
    const key = `${entryIdx}-${section}`;
    setExpandedSections((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const isSectionExpanded = (entryIdx: number, section: string) => {
    return expandedSections[`${entryIdx}-${section}`];
  };

  if (!entries || entries.length === 0) {
    return (
      <div className="p-4 bg-surface-raised border border-border rounded">
        <p className="text-text-muted">
          {t("dictionary:status.loadingFor", { word })}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
        <div className="flex items-center gap-3">
          <span className="text-2xl font-serif font-bold text-text-primary">
            {word}
          </span>
          <span className="px-2 py-0.5 text-xs bg-category-sentenceStudy-bg/20 text-category-sentenceStudy-fg border border-category-sentenceStudy-border/30 rounded">
            {source}
          </span>
        </div>
      </div>

      {/* Entries */}
      {entries.map((entry, idx: number) => {
        const sourceTerm = word || entry.headword || "";
        return (
          <div
            key={idx}
            className="bg-surface-card border border-border rounded-lg overflow-hidden"
          >
            {/* Entry Header */}
            <EntryHeader entry={entry} />

            {/* Senses */}
            <div className="p-4 space-y-4">
              <MediaSection assets={entry.assets} />

              {entry.senses?.map((sense: DictionarySense, sIdx: number) => (
                <div key={sIdx} className="space-y-2">
                  {/* Sense Header */}
                  <div className="flex items-start gap-2">
                    <span className="flex-shrink-0 w-6 h-6 rounded-full bg-action-primary-bg/20 text-action-primary-bg text-xs flex items-center justify-center font-bold">
                      {sense.index}
                    </span>
                    <div className="flex-1">
                      {(sense.part_of_speech || sense.grammar) && (
                        <span className="text-xs text-text-secondary me-2">
                          {sense.part_of_speech || sense.grammar}
                        </span>
                      )}
                      {sense.domain && (
                        <span className="text-xs text-text-muted me-2">
                          {sense.domain}
                        </span>
                      )}
                      <span className="text-text-primary">
                        {sense.definition}
                      </span>
                      <RevealableTranslation text={sense.primaryTranslation} />
                      <FieldChips
                        values={[
                          ...(sense.labels || []),
                          ...(sense.tags || []),
                        ]}
                      />
                      {(sense.definitions?.length || 0) > 1 && (
                        <div className="mt-2 space-y-1">
                          {(sense.definitions || [])
                            .filter(
                              (definition) =>
                                definition.text !== sense.definition,
                            )
                            .slice(0, 4)
                            .map((definition, definitionIdx) => (
                              <p
                                key={`${definition.text}-${definitionIdx}`}
                                className="text-sm text-text-secondary"
                              >
                                {definition.text}
                              </p>
                            ))}
                        </div>
                      )}
                      {(sense.synonyms?.length || 0) > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {(sense.synonyms || []).map((synonym) => (
                            <span
                              key={synonym}
                              className="px-1.5 py-0.5 text-xs rounded bg-surface-raised text-text-secondary"
                            >
                              {synonym}
                            </span>
                          ))}
                        </div>
                      )}
                      <RelatedTerms
                        terms={(sense.related_terms || []).filter(
                          (term) => term.relation !== "synonym",
                        )}
                        sourceTerm={sourceTerm}
                        onLookupTerm={onLookupTerm}
                      />
                    </div>
                  </div>

                  {/* Examples */}
                  {(sense.examples?.length || 0) > 0 && (
                    <div className="ms-8 space-y-2">
                      {(sense.examples || []).map(
                        (ex: DictionaryExample, exIdx: number) => (
                          <ExampleLine
                            key={exIdx}
                            example={ex}
                            className="border-s-2 border-border ps-3"
                          />
                        ),
                      )}
                    </div>
                  )}
                  {sense.note && (
                    <div className="ms-8 p-3 rounded bg-surface-raised text-sm">
                      <span className="text-xs uppercase tracking-wider text-text-muted">
                        {t("dictionary:sections.note")}
                      </span>
                      <p className="text-text-secondary mt-1">{sense.note}</p>
                      <RevealableTranslation text={sense.note_translation} />
                      {(sense.note_examples?.length || 0) > 0 && (
                        <div className="mt-2 space-y-2">
                          {(sense.note_examples || []).map((ex, exIdx) => (
                            <ExampleLine
                              key={exIdx}
                              example={ex}
                              className="border-s-2 border-border ps-3"
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {(sense.collocations?.length || 0) > 0 && (
                    <div className="ms-8 rounded bg-surface-raised/70 p-3">
                      <span className="text-xs uppercase tracking-wider text-text-muted">
                        {t("dictionary:sections.senseCollocations")}
                      </span>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {(sense.collocations || [])
                          .slice(0, 8)
                          .map((phrase, phraseIdx) => (
                            <span
                              key={`${phrase.phrase}-${phraseIdx}`}
                              className="rounded bg-action-primary-bg/10 px-2 py-1 text-xs text-action-primary-bg"
                            >
                              {phrase.phrase}
                            </span>
                          ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {/* Phrasal Verbs */}
              {(entry.phrasal_verbs?.length || 0) > 0 && (
                <div className="mt-4 pt-4 border-t border-border">
                  <span className="text-xs uppercase text-text-muted tracking-wider">
                    {t("dictionary:sections.phrasalVerbs")}
                  </span>
                  <div className="mt-2 space-y-2">
                    {(entry.phrasal_verbs || []).map(
                      (pv: DictionaryPhrasalVerb, pvIdx: number) => {
                        const phrase = typeof pv === "string" ? pv : pv.phrase;
                        const definition =
                          typeof pv === "string"
                            ? undefined
                            : getPhraseDefinition(pv);
                        const definitionCn =
                          typeof pv === "string"
                            ? undefined
                            : getPhraseTranslation(pv);
                        const examples =
                          typeof pv === "string" ? [] : pv.examples || [];

                        if (!phrase && !definition && !definitionCn) {
                          return null;
                        }

                        return (
                          <div
                            key={pvIdx}
                            className="p-2 bg-surface-raised rounded"
                          >
                            {phrase && (
                              <LookupTermButton
                                term={phrase}
                                origin={{
                                  sourceTerm,
                                  relation: "phrasal_verb",
                                }}
                                className="font-bold text-action-primary-bg"
                                onLookupTerm={onLookupTerm}
                              >
                                {phrase}
                              </LookupTermButton>
                            )}
                            {definition && (
                              <span className="ms-2 text-text-primary">
                                {definition}
                              </span>
                            )}
                            <RevealableTranslation text={definitionCn} />
                            {examples.length > 0 && (
                              <div className="mt-2 space-y-1 border-s border-border ps-3">
                                {examples.slice(0, 3).map((example, exIdx) => (
                                  <ExampleLine key={exIdx} example={example} />
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      },
                    )}
                  </div>
                </div>
              )}

              <PhraseList
                title={t("dictionary:sections.phrases")}
                phrases={entry.phrases}
                sourceTerm={sourceTerm}
                relation="phrase"
                onLookupTerm={onLookupTerm}
              />
              <PhraseList
                title={t("dictionary:sections.idioms")}
                phrases={entry.idioms}
                sourceTerm={sourceTerm}
                relation="idiom"
                onLookupTerm={onLookupTerm}
              />

              {(entry.related_terms?.length || 0) > 0 && (
                <div className="mt-4 border-t border-border pt-4">
                  <span className="text-xs uppercase tracking-wider text-text-muted">
                    {t("dictionary:sections.relatedTerms")}
                  </span>
                  <RelatedTerms
                    terms={entry.related_terms}
                    sourceTerm={sourceTerm}
                    onLookupTerm={onLookupTerm}
                  />
                </div>
              )}

              <LinksSection
                links={entry.links}
                sourceTerm={sourceTerm}
                onLookupTerm={onLookupTerm}
              />

              {/* ========== EXTENDED DATA SECTIONS ========== */}

              {/* Etymology (Word Origin) */}
              {entry.etymology && (
                <div className="mt-4 pt-4 border-t border-border">
                  <button
                    onClick={() => toggleSection(idx, "etymology")}
                    className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                  >
                    <span>
                      {isSectionExpanded(idx, "etymology") ? "▼" : "▶"}
                    </span>
                    <span aria-hidden="true">📜</span>
                    <span>{t("dictionary:sections.wordOrigin")}</span>
                  </button>
                  {isSectionExpanded(idx, "etymology") && (
                    <div className="mt-2 p-3 bg-surface-raised rounded text-sm">
                      <div className="flex flex-wrap gap-3">
                        {entry.etymology.century && (
                          <span className="px-2 py-1 bg-status-warning-fg/20 text-status-warning-fg rounded text-xs">
                            {entry.etymology.century}
                          </span>
                        )}
                        {entry.etymology.origin && (
                          <span className="text-text-primary">
                            {t("dictionary:entry.origin", {
                              origin: entry.etymology.origin,
                            })}
                          </span>
                        )}
                        {entry.etymology.meaning && (
                          <span className="text-text-secondary">
                            {entry.etymology.meaning}
                          </span>
                        )}
                      </div>
                      {entry.etymology.note && (
                        <p className="mt-2 text-text-muted text-xs">
                          {entry.etymology.note}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Verb Table */}
              {entry.verb_table && (
                <div className="mt-4 pt-4 border-t border-border">
                  <button
                    onClick={() => toggleSection(idx, "verb_table")}
                    className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                  >
                    <span>
                      {isSectionExpanded(idx, "verb_table") ? "▼" : "▶"}
                    </span>
                    <span aria-hidden="true">📝</span>
                    <span>{t("dictionary:sections.verbTable")}</span>
                  </button>
                  {isSectionExpanded(idx, "verb_table") && (
                    <div className="mt-2 p-3 bg-surface-raised rounded">
                      <div className="mb-3 pb-2 border-b border-border/50">
                        <span className="text-xs text-text-muted me-2">
                          {t("dictionary:sections.baseForm")}:
                        </span>
                        <span className="text-sm font-bold text-action-primary-bg font-serif">
                          {entry.verb_table.lemma}
                        </span>
                      </div>
                      <div className="text-xs font-mono">
                        {(entry.verb_table.simple_forms?.length || 0) > 0 && (
                          <div className="mb-3">
                            <span className="text-text-secondary block mb-1">
                              {t("dictionary:sections.simpleForms")}
                            </span>
                            <div className="grid grid-cols-2 gap-1">
                              {(entry.verb_table.simple_forms || [])
                                .slice(0, 6)
                                .map((f: DictionaryVerbForm, fIdx: number) => (
                                  <div key={fIdx} className="flex gap-2">
                                    <span className="text-text-muted w-20 truncate">
                                      {f.tense}
                                    </span>
                                    <span className="text-action-primary-bg">
                                      {f.auxiliary && (
                                        <span className="text-text-secondary">
                                          {f.auxiliary}{" "}
                                        </span>
                                      )}
                                      {f.form}
                                    </span>
                                  </div>
                                ))}
                            </div>
                          </div>
                        )}
                        {(entry.verb_table.continuous_forms?.length || 0) >
                          0 && (
                          <div>
                            <span className="text-text-secondary block mb-1">
                              {t("dictionary:sections.continuousForms")}
                            </span>
                            <div className="grid grid-cols-2 gap-1">
                              {(entry.verb_table.continuous_forms || [])
                                .slice(0, 4)
                                .map((f: DictionaryVerbForm, fIdx: number) => (
                                  <div key={fIdx} className="flex gap-2">
                                    <span className="text-text-muted w-20 truncate">
                                      {f.tense}
                                    </span>
                                    <span className="text-action-primary-bg">
                                      {f.auxiliary && (
                                        <span className="text-text-secondary">
                                          {f.auxiliary}{" "}
                                        </span>
                                      )}
                                      {f.form}
                                    </span>
                                  </div>
                                ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Thesaurus */}
              {entry.thesaurus &&
                ((entry.thesaurus.entries?.length || 0) > 0 ||
                  (entry.thesaurus.word_sets?.length || 0) > 0) && (
                  <div className="mt-4 pt-4 border-t border-border">
                    <button
                      onClick={() => toggleSection(idx, "thesaurus")}
                      className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                    >
                      <span>
                        {isSectionExpanded(idx, "thesaurus") ? "▼" : "▶"}
                      </span>
                      <span aria-hidden="true">📚</span>
                      <span>{t("dictionary:sections.thesaurus")}</span>
                      {entry.thesaurus.topic && (
                        <span className="text-text-secondary normal-case">
                          ({entry.thesaurus.topic})
                        </span>
                      )}
                    </button>
                    {isSectionExpanded(idx, "thesaurus") && (
                      <div className="mt-2 p-3 bg-surface-raised rounded space-y-3">
                        {(entry.thesaurus.entries?.length || 0) > 0 && (
                          <div className="space-y-2">
                            {(entry.thesaurus.entries || [])
                              .slice(0, 8)
                              .map(
                                (
                                  te: DictionaryThesaurusEntry,
                                  teIdx: number,
                                ) => (
                                  <div
                                    key={teIdx}
                                    className="border-s-2 border-border ps-3"
                                  >
                                    <button
                                      onClick={() =>
                                        toggleSection(idx, `thes_${teIdx}`)
                                      }
                                      className="flex items-start gap-2 w-full text-start hover:bg-surface-raisedHover p-1 -ms-1 rounded transition-colors"
                                    >
                                      <span className="text-text-muted text-xs mt-0.5">
                                        {isSectionExpanded(idx, `thes_${teIdx}`)
                                          ? "▼"
                                          : "▶"}
                                      </span>
                                      <span className="text-status-info-fg font-medium">
                                        {te.word}
                                      </span>
                                      {te.definition && (
                                        <span className="text-text-secondary text-sm">
                                          - {te.definition}
                                        </span>
                                      )}
                                    </button>
                                    {isSectionExpanded(idx, `thes_${teIdx}`) &&
                                      (te.examples?.length || 0) > 0 && (
                                        <div className="ms-6 mt-1 space-y-1">
                                          {(te.examples || []).map(
                                            (ex: string, exIdx: number) => (
                                              <p
                                                key={exIdx}
                                                className="text-text-secondary text-sm italic"
                                              >
                                                • {ex}
                                              </p>
                                            ),
                                          )}
                                        </div>
                                      )}
                                  </div>
                                ),
                              )}
                          </div>
                        )}
                        {(entry.thesaurus.word_sets?.length || 0) > 0 && (
                          <div>
                            <span className="text-text-muted text-xs block mb-2">
                              {t("dictionary:sections.wordSets")}:
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {(entry.thesaurus.word_sets || [])
                                .slice(0, 20)
                                .map((ws: string, wsIdx: number) => (
                                  <span
                                    key={wsIdx}
                                    className="px-2 py-0.5 text-xs bg-surface-card text-text-secondary rounded hover:text-text-primary transition-colors"
                                  >
                                    {ws}
                                  </span>
                                ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

              {(entry.collocations?.length || 0) > 0 && (
                <Collocations
                  key={`${sourceTerm}-${entry.collocations?.length || 0}`}
                  collocations={entry.collocations || []}
                />
              )}

              {(entry.extra_examples?.length || 0) > 0 && (
                <ExtraExamplesSection
                  key={`${sourceTerm}-${entry.extra_examples?.length || 0}`}
                  examples={entry.extra_examples || []}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default DictionaryResults;
