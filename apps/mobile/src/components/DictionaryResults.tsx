import React, { memo, useState } from "react";
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  Pressable,
} from "react-native";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import { Image } from "expo-image";
import { Volume2, ChevronDown } from "lucide-react-native";
import { authService } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type {
  DictionaryDisplayAsset,
  DictionaryDisplayAudio,
  DictionaryDisplayExample,
  DictionaryDisplayInflection,
  DictionaryDisplayPhrase,
  DictionaryDisplayRelatedTerm,
  LookupOrigin,
} from "@lumoralingo/shared";
import { getApiBaseUrl } from "../lib/platform-init";
import { rgbaToken } from "../styles/tokens";
import { resolveAssetUrl } from "../utils/navHelpers";
import { showNativeNotice } from "./ui/nativeNotice";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";
import { ForwardChevronIcon } from "./ui/DirectionalIcons";

type DictionaryPhrasalVerb =
  | string
  | {
      phrase?: string;
      definition?: string;
      primaryTranslation?: string;
      definitions?: Array<{ text?: string; translation?: string }>;
      translations?: string[];
      examples?: Array<{ text?: string; translation?: string }>;
      labels?: string[];
    };

type DictionaryAudio = DictionaryDisplayAudio;
type LookupTermHandler = (term: string, origin?: LookupOrigin) => void;
type AudioSubscription = ReturnType<AudioPlayer["addListener"]>;
type DictionaryInflection = Partial<DictionaryDisplayInflection> & {
  form?: string;
  label?: string;
  tags?: string[];
};
type DictionaryExampleLike = Partial<DictionaryDisplayExample> & {
  text?: string;
  translation?: string;
  audio_url?: string;
};
type DictionaryCollocation = {
  pattern?: string;
  phrase?: string;
  part_of_speech?: string;
  translation?: string;
  primaryTranslation?: string;
  translations?: string[];
  definitions?: Array<{ translation?: string }>;
  examples?: DictionaryExampleLike[];
};

type DictionaryListType = "collocations" | "extraExamples" | "senses";

type DictionaryAudioLabels = {
  uk: string;
  us: string;
  numbered: (number: number) => string;
};

const DICTIONARY_LIST_BATCH_SIZE = 10;
const DICTIONARY_INITIAL_SENSE_COUNT = 5;
const DICTIONARY_SENSE_BATCH_SIZE = 3;
const DICTIONARY_SENSE_EXAMPLE_PREVIEW_COUNT = 2;
const DICTIONARY_HEAVY_ENTRY_ITEM_LIMIT = 60;

const dictionaryLayoutStyles = StyleSheet.create({
  compactHeader: { paddingVertical: 8 },
  compactBody: { paddingVertical: 12 },
});

const itemCount = (value: unknown) => (Array.isArray(value) ? value.length : 0);

const getDictionaryEntryItemCount = (entry: any) =>
  itemCount(entry.assets) +
  itemCount(entry.collocations) +
  itemCount(entry.extra_examples) +
  itemCount(entry.idioms) +
  itemCount(entry.links) +
  itemCount(entry.phrasal_verbs) +
  itemCount(entry.phrases) +
  itemCount(entry.related_terms) +
  itemCount(entry.senses) +
  (Array.isArray(entry.senses)
    ? entry.senses.reduce(
        (total: number, sense: any) =>
          total +
          itemCount(sense.collocations) +
          itemCount(sense.examples) +
          itemCount(sense.note_examples) +
          itemCount(sense.related_terms) +
          itemCount(sense.synonyms),
        0,
      )
    : 0);

const labelText = (value?: string) => (value || "").replace(/_/g, " ");

const uniqueLabels = (values: Array<string | undefined>) =>
  Array.from(new Set(values.filter(Boolean) as string[]));

const getPhraseDefinition = (phrase: DictionaryPhrasalVerb) => {
  if (typeof phrase === "string") return undefined;
  return (
    phrase.definition || phrase.definitions?.find((item) => item.text)?.text
  );
};

const getPhraseTranslation = (phrase: DictionaryPhrasalVerb) => {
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

const getExampleDisplay = (example: DictionaryExampleLike) => {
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

const LookupTermPressable = ({
  term,
  origin,
  children,
  textClassName,
  onLookupTerm,
}: {
  term?: string;
  origin?: LookupOrigin;
  children: React.ReactNode;
  textClassName: string;
  onLookupTerm?: LookupTermHandler;
}) => {
  const { t } = useI18n();
  const lookupTerm = getLookupTerm(term);
  if (!lookupTerm || !onLookupTerm) {
    return <Text className={textClassName}>{children}</Text>;
  }

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={t("dictionary:actions.lookUp", {
        term: lookupTerm,
      })}
      onPress={() => onLookupTerm(lookupTerm, origin)}
    >
      <Text className={textClassName}>{children}</Text>
    </TouchableOpacity>
  );
};

const imageResourceExtensions = /\.(gif|jpe?g|png|svg|webp)(?:$|[?#])/i;

const assetPath = (asset: DictionaryDisplayAsset) =>
  [asset.original_path, asset.api_url].filter(Boolean).join(" ");

const isDictionaryUiImageAsset = (asset: DictionaryDisplayAsset) => {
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

const isImageAsset = (asset: DictionaryDisplayAsset) => {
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
  resourceIdentity(audio?.api_url) ||
  resourceIdentity(audio?.original_path) ||
  audio?.label ||
  "";

const playableAudioUrl = (audio: DictionaryAudio) =>
  audio.api_url ||
  (audio.original_path?.startsWith("http") ? audio.original_path : undefined);

const resolveAudioUrl = (url?: string) => {
  if (!url) return undefined;
  if (/^https?:\/\//i.test(url)) return url;

  const apiBase = getApiBaseUrl().replace(/\/$/, "");
  if (!apiBase) return url;
  return url.startsWith("/") ? `${apiBase}${url}` : `${apiBase}/${url}`;
};

const isBackendAudioUrl = (url: string) => {
  const apiBase = getApiBaseUrl();
  if (!apiBase) return false;

  try {
    return new URL(url).origin === new URL(apiBase).origin;
  } catch {
    return false;
  }
};

let currentDictionaryAudioPlayer: AudioPlayer | null = null;
let currentDictionaryAudioSubscription: AudioSubscription | null = null;

const stopDictionaryAudioPlayback = () => {
  const subscription = currentDictionaryAudioSubscription;
  currentDictionaryAudioSubscription = null;
  subscription?.remove();

  const player = currentDictionaryAudioPlayer;
  currentDictionaryAudioPlayer = null;
  if (!player) return;

  try {
    player.pause();
    player.remove();
  } catch {
    // Ignore teardown races from short clips finishing while a new one starts.
  }
};

const playDictionaryAudio = async (audio: DictionaryAudio) => {
  const uri = resolveAudioUrl(playableAudioUrl(audio));
  if (!uri) return;

  stopDictionaryAudioPlayback();

  const token = isBackendAudioUrl(uri)
    ? await authService.getAccessToken().catch(() => null)
    : null;
  const source = token
    ? { uri, headers: { Authorization: `Bearer ${token}` } }
    : { uri };

  const player = createAudioPlayer(source, { updateInterval: 500 });
  currentDictionaryAudioPlayer = player;
  currentDictionaryAudioSubscription = player.addListener(
    "playbackStatusUpdate",
    (status: AudioStatus) => {
      if (!status.isLoaded || !status.didJustFinish) return;
      if (currentDictionaryAudioPlayer !== player) return;
      stopDictionaryAudioPlayback();
    },
  );
  player.play();
};

const hasAudioResource = (audio?: DictionaryAudio) =>
  Boolean(audio && playableAudioUrl(audio));

const getEntryAudio = (
  entry: any,
  labels: DictionaryAudioLabels,
): DictionaryAudio[] => {
  const explicitAudio: DictionaryAudio[] = [];
  const addAudio = (
    audio: DictionaryAudio | undefined,
    fallbackLabel: string,
  ) => {
    if (!hasAudioResource(audio)) return;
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
    if (!hasAudioResource(audio) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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

const getRegionalEntryAudio = (entry: any, labels: DictionaryAudioLabels) => {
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

const getStandalonePronunciation = (entry: any) => {
  if (
    !entry.pronunciation ||
    isSamePronunciation(entry.pronunciation, entry.pronunciation_uk) ||
    isSamePronunciation(entry.pronunciation, entry.pronunciation_us)
  ) {
    return undefined;
  }
  return entry.pronunciation;
};

const getExampleAudio = (
  example: DictionaryExampleLike,
  fallbackLabel: string,
): DictionaryAudio | undefined =>
  example.audio ||
  (example.audio_url
    ? { api_url: example.audio_url, label: fallbackLabel }
    : undefined);

const assetImageStyle = { width: "100%", height: 120 } as const;

const FieldChips = memo(function FieldChips({
  values,
  className = "mt-2",
}: {
  values: Array<string | undefined>;
  className?: string;
}) {
  const labels = uniqueLabels(values);
  if (labels.length === 0) return null;
  return (
    <View className={`flex-row flex-wrap gap-1.5 ${className}`}>
      {labels.map((label) => (
        <View key={label} className="px-1.5 py-0.5 bg-surface-raised rounded">
          <Text className="text-text-secondary text-xs">
            {labelText(label)}
          </Text>
        </View>
      ))}
    </View>
  );
});

const HeaderChips = memo(function HeaderChips({
  values,
}: {
  values: Array<string | undefined>;
}) {
  const labels = uniqueLabels(values);
  if (labels.length === 0) return null;

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      testID="dictionary-entry-header-tags"
      style={{ flexGrow: 0, flexShrink: 1 }}
      contentContainerStyle={{ gap: 6, alignItems: "center" }}
    >
      {labels.map((label) => (
        <View key={label} className="px-1.5 py-0.5 bg-surface-raised rounded">
          <Text className="text-text-secondary text-xs">
            {labelText(label)}
          </Text>
        </View>
      ))}
    </ScrollView>
  );
});

const RelatedTerms = memo(function RelatedTerms({
  terms,
  sourceTerm,
  onLookupTerm,
}: {
  terms?: DictionaryDisplayRelatedTerm[];
  sourceTerm: string;
  onLookupTerm?: LookupTermHandler;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  if (!terms || terms.length === 0) return null;
  return (
    <View className="flex-row flex-wrap gap-1.5 mt-2">
      {terms.slice(0, 18).map((term, idx) => (
        <View
          key={`${term.relation || "related"}-${term.term}-${idx}`}
          className="px-1.5 py-0.5 bg-surface-raised rounded border border-border-subtle"
          style={nativeWindFallbacks.borderDefault}
        >
          <LookupTermPressable
            term={term.term}
            origin={{ sourceTerm, relation: term.relation || "related" }}
            textClassName="text-text-secondary text-xs"
            onLookupTerm={onLookupTerm}
          >
            {term.relation ? `${labelText(term.relation)}: ` : ""}
            {term.term}
          </LookupTermPressable>
        </View>
      ))}
    </View>
  );
});

const PhraseList = memo(function PhraseList({
  title,
  phrases,
}: {
  title: string;
  phrases?: DictionaryDisplayPhrase[];
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  if (!phrases || phrases.length === 0) return null;
  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
        {title}
      </Text>
      <View className="space-y-2">
        {phrases.slice(0, 12).map((phrase, idx) => (
          <View
            key={`${phrase.phrase || title}-${idx}`}
            className="p-2 bg-surface-raised rounded"
          >
            {phrase.phrase ? (
              <Text className="font-bold text-action-primary-bg">
                {phrase.phrase}
              </Text>
            ) : null}
            {getPhraseDefinition(phrase) ? (
              <Text className="text-text-primary mt-1">
                {getPhraseDefinition(phrase)}
              </Text>
            ) : null}
            <RevealableTranslation text={getPhraseTranslation(phrase)} />
            <FieldChips values={phrase.labels || []} />
            {(phrase.examples?.length || 0) > 0 ? (
              <View
                className="mt-2 pl-3 border-l-2 border-border"
                style={nativeWindFallbacks.borderLeftDefault}
              >
                {(phrase.examples || []).slice(0, 3).map((example, exIdx) => (
                  <ExampleLine key={exIdx} example={example} />
                ))}
              </View>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
});

const LinksSection = memo(function LinksSection({
  links,
  sourceTerm,
  onLookupTerm,
}: {
  links?: any[];
  sourceTerm: string;
  onLookupTerm?: LookupTermHandler;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  if (!links || links.length === 0) return null;
  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
        {t("dictionary:sections.crossReferences")}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {links.slice(0, 20).map((link, idx) => {
          const text =
            link.label || link.source_text || link.target || link.href;
          const lookupTerm = getLookupTerm(link.target) || getLookupTerm(text);
          if (!text) return null;
          return (
            <View
              key={`${text}-${idx}`}
              className="px-2 py-1 bg-surface-raised rounded border border-border-subtle"
              style={nativeWindFallbacks.borderDefault}
            >
              <LookupTermPressable
                term={lookupTerm}
                origin={{
                  sourceTerm,
                  relation: link.relation || "cross_reference",
                }}
                textClassName="text-text-secondary text-xs"
                onLookupTerm={onLookupTerm}
              >
                {link.relation && link.relation !== "cross_reference"
                  ? `${labelText(link.relation)}: `
                  : ""}
                {text}
              </LookupTermPressable>
            </View>
          );
        })}
      </View>
    </View>
  );
});

const MediaSection = memo(function MediaSection({
  assets,
}: {
  assets?: DictionaryDisplayAsset[];
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  const mediaAssets = (assets || []).filter((asset) => isImageAsset(asset));
  if (mediaAssets.length === 0) return null;
  return (
    <View
      className="p-3 bg-surface-raised rounded border border-border-subtle"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="space-y-2">
        {mediaAssets.slice(0, 8).map((asset, idx) => {
          const key = asset.api_url || asset.original_path || `${idx}`;
          const imageUrl = resolveAssetUrl(
            asset.api_url || asset.original_path,
          );
          return (
            <View
              key={`${key}-${idx}`}
              className="p-2 bg-surface-raised rounded border border-border-subtle"
              style={nativeWindFallbacks.borderDefault}
            >
              {isImageAsset(asset) && imageUrl ? (
                <Image
                  source={{ uri: imageUrl }}
                  contentFit="contain"
                  style={assetImageStyle}
                />
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
});

function RevealableTranslation({
  text,
  buttonClassName = "mt-1",
}: {
  text?: string;
  buttonClassName?: string;
}) {
  const { t } = useI18n();
  const [isVisible, setIsVisible] = useState(false);

  if (!text) return null;

  if (isVisible) {
    return (
      <Text
        className="text-text-muted text-xs mt-1"
        onPress={() => setIsVisible(false)}
      >
        {text}
      </Text>
    );
  }

  return (
    <TouchableOpacity
      className={`flex-row items-center gap-1.5 ${buttonClassName}`}
      onPress={() => setIsVisible(true)}
    >
      <Text className="text-text-muted text-xs">
        {t("dictionary:actions.translate")}
      </Text>
    </TouchableOpacity>
  );
}

const AudioIconBadge = memo(function AudioIconBadge({
  audio,
  label,
}: {
  audio?: DictionaryAudio;
  label: string;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  if (!hasAudioResource(audio)) return null;

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={t("dictionary:actions.playAudio", { label })}
      onPress={() => {
        void playDictionaryAudio(audio).catch(() => {
          showNativeNotice({
            message: describeMessage("dictionary:audio.playbackError"),
            tone: "warning",
            dedupeKey: "dictionary-audio-failed",
          });
        });
      }}
      className="h-6 w-6 items-center justify-center rounded-full border border-action-primary-bg/25 bg-action-primary-bg/10"
      style={nativeWindFallbacks.primarySoft}
    >
      <Volume2 size={13} color={colors.action.primaryBg} />
    </TouchableOpacity>
  );
});

const PronunciationLine = memo(function PronunciationLine({
  marker,
  pronunciation,
  audio,
  audioLabel,
}: {
  marker?: string;
  pronunciation?: string;
  audio?: DictionaryAudio;
  audioLabel: string;
}) {
  const value = cleanPronunciation(pronunciation);
  if (!value && !audio) return null;

  return (
    <View className="flex-row items-center gap-1.5">
      {marker ? (
        <Text className="text-xs font-bold uppercase text-text-muted">
          {marker}
        </Text>
      ) : null}
      {value ? (
        <Text className="text-text-secondary text-sm font-mono">/{value}/</Text>
      ) : null}
      <AudioIconBadge audio={audio} label={audio?.label || audioLabel} />
    </View>
  );
});

const EntryPronunciations = memo(function EntryPronunciations({
  entry,
}: {
  entry: any;
}) {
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
    <View className="mt-2 flex-row flex-wrap items-center gap-3">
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
          {primaryPronunciation ? (
            <PronunciationLine
              marker="IPA"
              pronunciation={primaryPronunciation}
              audio={undefined}
              audioLabel={t("dictionary:audio.pronunciation")}
            />
          ) : null}
        </>
      ) : (
        <PronunciationLine
          pronunciation={primaryPronunciation}
          audio={genericAudio}
          audioLabel={genericAudio?.label || t("dictionary:audio.generic")}
        />
      )}

      {extraAudio.length > 0 ? (
        <View className="flex-row items-center gap-1.5">
          <Text className="text-xs font-bold uppercase text-text-muted">
            {t("dictionary:audio.generic")}
          </Text>
          {extraAudio.map((item, idx) => (
            <AudioIconBadge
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
        </View>
      ) : null}
    </View>
  );
});

const EntryInflections = memo(function EntryInflections({
  inflections,
}: {
  inflections?: DictionaryInflection[] | string;
}) {
  const { t } = useI18n();
  if (!inflections) return null;

  if (!Array.isArray(inflections)) {
    return (
      <Text className="mt-2 text-sm italic text-text-muted font-serif">
        {inflections}
      </Text>
    );
  }

  const items = inflections.filter(
    (inflection) => inflection.form || inflection.label || inflection.audio,
  );
  if (items.length === 0) return null;

  return (
    <View className="mt-2 flex-row flex-wrap items-center gap-2">
      <Text className="text-xs font-bold uppercase tracking-wide text-text-muted">
        {t("dictionary:sections.forms")}
      </Text>
      {items.map((inflection, idx) => (
        <View
          key={`${inflection.form || inflection.label || "form"}-${idx}`}
          className="flex-row items-center gap-1.5"
        >
          {inflection.form ? (
            <Text className="font-serif italic text-text-secondary">
              {inflection.form}
            </Text>
          ) : null}
          {inflection.label ? (
            <Text className="text-xs text-text-secondary">
              ({inflection.label})
            </Text>
          ) : null}
          {(inflection.tags?.length || 0) > 0 ? (
            <Text className="text-xs text-text-secondary">
              [{(inflection.tags || []).map(labelText).join(", ")}]
            </Text>
          ) : null}
          <AudioIconBadge
            audio={inflection.audio}
            label={t("dictionary:audio.forForm", {
              form: inflection.form || inflection.label || "—",
            })}
          />
        </View>
      ))}
    </View>
  );
});

const ExampleLine = memo(function ExampleLine({
  example,
  separateEmbeddedTranslation = false,
}: {
  example: DictionaryExampleLike;
  separateEmbeddedTranslation?: boolean;
}) {
  const { t } = useI18n();
  const display = separateEmbeddedTranslation
    ? getExampleDisplay(example)
    : { text: example.text, translation: example.translation };

  return (
    <View>
      {example.grammar_pattern ? (
        <Text className="text-text-muted text-xs font-mono mb-1">
          {example.grammar_pattern}
        </Text>
      ) : null}
      <View className="flex-row items-start gap-2">
        {display.text ? (
          <Text className="min-w-0 flex-1 text-text-primary italic text-sm">
            {display.text}
          </Text>
        ) : null}
        <AudioIconBadge
          audio={getExampleAudio(example, t("dictionary:audio.example"))}
          label={t("dictionary:audio.example")}
        />
      </View>
      <RevealableTranslation
        text={display.translation}
        buttonClassName="mt-0"
      />
    </View>
  );
});

const EntryHeader = memo(function EntryHeader({
  entry,
  plain = false,
  compact = false,
}: {
  entry: any;
  plain?: boolean;
  compact?: boolean;
}) {
  const { t, formatter } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <View
      className={
        plain
          ? "py-3 border-b border-border"
          : "px-4 py-3 bg-surface-raised border-b border-border"
      }
      style={[
        nativeWindFallbacks.borderBottomDefault,
        compact && dictionaryLayoutStyles.compactHeader,
      ]}
    >
      <View className="flex-row items-center gap-2 flex-wrap">
        <Text className="font-bold text-text-primary">{entry.headword}</Text>
        {entry.homnum && (
          <Text className="text-xs text-text-muted">#{entry.homnum}</Text>
        )}
        {entry.frequency && (
          <Text className="text-status-warning-fg text-xs">
            {t("dictionary:entry.frequency", {
              level:
                formatter.formatNumber(Number(entry.frequency)) ||
                String(entry.frequency),
            })}
          </Text>
        )}
        {entry.part_of_speech && (
          <View className="px-2 py-0.5 bg-action-info-bg/15 rounded">
            <Text className="text-action-info-bg text-xs">
              {entry.part_of_speech}
            </Text>
          </View>
        )}
        <HeaderChips
          values={[...(entry.labels || []), ...(entry.tags || [])]}
        />
      </View>
      <EntryPronunciations entry={entry} />
      <EntryInflections inflections={entry.inflections} />
    </View>
  );
});

const SenseItem = memo(function SenseItem({
  sense,
  index,
  sourceTerm,
  onLookupTerm,
}: {
  sense: any;
  index: number;
  sourceTerm: string;
  onLookupTerm?: LookupTermHandler;
}) {
  const { t, formatter } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const senseLabel = sense.part_of_speech || sense.grammar;
  const examples = Array.isArray(sense.examples) ? sense.examples : [];
  const [showAllExamples, setShowAllExamples] = useState(false);
  const visibleExamples = showAllExamples
    ? examples
    : examples.slice(0, DICTIONARY_SENSE_EXAMPLE_PREVIEW_COUNT);
  const hiddenExampleCount = Math.max(
    0,
    examples.length - DICTIONARY_SENSE_EXAMPLE_PREVIEW_COUNT,
  );
  const formattedSenseNumber = formatter.formatNumber(index);

  return (
    <View className="space-y-2">
      <View className="flex-row items-start gap-2">
        <View className="w-6 h-6 rounded-full bg-action-primary-bg/20 items-center justify-center">
          <Text className="text-action-primary-bg text-xs font-bold">
            {formattedSenseNumber}
          </Text>
        </View>
        <View className="flex-1">
          {senseLabel && (
            <Text className="text-text-secondary text-xs mr-2">
              {senseLabel}
            </Text>
          )}
          {sense.domain && (
            <Text className="text-text-muted text-xs mr-2">{sense.domain}</Text>
          )}
          <Text className="text-text-primary">{sense.definition}</Text>
          <RevealableTranslation text={sense.primaryTranslation} />
          <FieldChips
            values={[...(sense.labels || []), ...(sense.tags || [])]}
          />
          {sense.definitions && sense.definitions.length > 1 && (
            <View className="mt-2 space-y-1">
              {sense.definitions
                .filter(
                  (definition: any) => definition.text !== sense.definition,
                )
                .slice(0, 4)
                .map((definition: any, definitionIdx: number) => (
                  <Text
                    key={`${definition.text}-${definitionIdx}`}
                    className="text-text-secondary text-sm"
                  >
                    {definition.text}
                  </Text>
                ))}
            </View>
          )}
          {sense.synonyms && sense.synonyms.length > 0 && (
            <View className="flex-row flex-wrap gap-1.5 mt-2">
              {sense.synonyms.map((synonym: string) => (
                <View
                  key={synonym}
                  className="px-1.5 py-0.5 bg-surface-raised rounded"
                >
                  <Text className="text-text-secondary text-xs">{synonym}</Text>
                </View>
              ))}
            </View>
          )}
          <RelatedTerms
            terms={(sense.related_terms || []).filter(
              (term: DictionaryDisplayRelatedTerm) =>
                term.relation !== "synonym",
            )}
            sourceTerm={sourceTerm}
            onLookupTerm={onLookupTerm}
          />
        </View>
      </View>
      {examples.length > 0 && (
        <View className="ml-8 space-y-2">
          {visibleExamples.map((ex: any, exIdx: number) => (
            <View
              key={exIdx}
              className="pl-3 border-l-2 border-border"
              style={nativeWindFallbacks.borderLeftDefault}
            >
              <ExampleLine example={ex} />
            </View>
          ))}
          {examples.length > DICTIONARY_SENSE_EXAMPLE_PREVIEW_COUNT ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={
                showAllExamples
                  ? t("dictionary:senseExamples.a11yShowFewer", {
                      formattedSenseNumber,
                    })
                  : t("dictionary:senseExamples.a11yShowMore", {
                      count: hiddenExampleCount,
                      formattedCount:
                        formatter.formatNumber(hiddenExampleCount),
                      formattedSenseNumber,
                    })
              }
              onPress={() => setShowAllExamples((current) => !current)}
            >
              <Text className="text-xs font-medium text-action-primary-bg">
                {showAllExamples
                  ? t("dictionary:senseExamples.showFewer")
                  : t("dictionary:senseExamples.showMore", {
                      count: hiddenExampleCount,
                      formattedCount:
                        formatter.formatNumber(hiddenExampleCount),
                    })}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}
      {sense.note && (
        <View className="ml-8 p-3 bg-surface-raised rounded">
          <Text className="text-text-muted text-xs uppercase tracking-wider">
            {t("dictionary:sections.note")}
          </Text>
          <Text className="text-text-secondary text-sm mt-1">{sense.note}</Text>
          <RevealableTranslation text={sense.note_translation} />
          {sense.note_examples && sense.note_examples.length > 0 && (
            <View className="mt-2 space-y-2">
              {sense.note_examples.map((ex: any, exIdx: number) => (
                <View
                  key={exIdx}
                  className="pl-3 border-l-2 border-border"
                  style={nativeWindFallbacks.borderLeftDefault}
                >
                  <ExampleLine example={ex} />
                </View>
              ))}
            </View>
          )}
        </View>
      )}
      {sense.collocations && sense.collocations.length > 0 && (
        <View className="ml-8 p-3 bg-surface-raised rounded">
          <Text className="text-text-muted text-xs uppercase tracking-wider mb-2">
            {t("dictionary:sections.senseCollocations")}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {sense.collocations
              .slice(0, 8)
              .map((phrase: any, phraseIdx: number) => (
                <View
                  key={`${phrase.phrase}-${phraseIdx}`}
                  className="px-2 py-1 bg-action-primary-bg/20 rounded"
                >
                  <Text className="text-action-primary-bg text-xs">
                    {phrase.phrase}
                  </Text>
                </View>
              ))}
          </View>
        </View>
      )}
    </View>
  );
});

const PhrasalVerbs = memo(function PhrasalVerbs({
  phrasalVerbs,
  sourceTerm,
  onLookupTerm,
}: {
  phrasalVerbs: DictionaryPhrasalVerb[];
  sourceTerm: string;
  onLookupTerm?: LookupTermHandler;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
        {t("dictionary:sections.phrasalVerbs")}
      </Text>
      <View className="space-y-2">
        {phrasalVerbs.map((pv, pvIdx) => {
          const phrase = typeof pv === "string" ? pv : pv.phrase;
          const definition = getPhraseDefinition(pv);
          const definitionCn = getPhraseTranslation(pv);
          const examples = typeof pv === "string" ? [] : pv.examples || [];

          if (!phrase && !definition && !definitionCn) {
            return null;
          }

          return (
            <View key={pvIdx} className="p-2 bg-surface-raised rounded">
              {phrase && (
                <LookupTermPressable
                  term={phrase}
                  origin={{ sourceTerm, relation: "phrasal_verb" }}
                  textClassName="font-bold text-action-primary-bg"
                  onLookupTerm={onLookupTerm}
                >
                  {phrase}
                </LookupTermPressable>
              )}
              {definition && (
                <Text className="text-text-primary ml-2">{definition}</Text>
              )}
              <RevealableTranslation text={definitionCn} />
              {examples.length > 0 ? (
                <View
                  className="mt-2 space-y-1 border-l-2 border-border pl-3"
                  style={nativeWindFallbacks.borderLeftDefault}
                >
                  {examples.slice(0, 3).map((example, exIdx) => (
                    <ExampleLine key={exIdx} example={example} />
                  ))}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
});

const IncrementalListControl = memo(function IncrementalListControl({
  itemType,
  totalCount,
  visibleCount,
  batchSize = DICTIONARY_LIST_BATCH_SIZE,
  onShowMore,
  testID,
}: {
  batchSize?: number;
  itemType: DictionaryListType;
  totalCount: number;
  visibleCount: number;
  onShowMore: () => void;
  testID: string;
}) {
  const { t, formatter } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const remainingCount = Math.max(0, totalCount - visibleCount);
  if (remainingCount === 0) return null;

  const nextBatchSize = Math.min(batchSize, remainingCount);
  const messageValues = {
    count: nextBatchSize,
    formattedCount: formatter.formatNumber(nextBatchSize),
    formattedRemainingCount: formatter.formatNumber(remainingCount),
  };
  const accessibilityLabel =
    itemType === "collocations"
      ? t("dictionary:lists.showNextCollocations", messageValues)
      : itemType === "extraExamples"
        ? t("dictionary:lists.showNextExtraExamples", messageValues)
        : t("dictionary:lists.showNextSenses", messageValues);

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      onPress={onShowMore}
      style={themedStyles.incrementalListControl}
    >
      <Text className="text-xs font-medium text-action-primary-bg">
        {t("dictionary:actions.showMoreCount", {
          formattedCount: formatter.formatNumber(nextBatchSize),
        })}
      </Text>
      <Text
        className="text-xs text-text-muted"
        style={themedStyles.incrementalListRemaining}
      >
        {t("dictionary:lists.remaining", {
          formattedCount: formatter.formatNumber(remainingCount),
        })}
      </Text>
    </TouchableOpacity>
  );
});

const Collocations = memo(function Collocations({
  collocations,
}: {
  collocations: DictionaryCollocation[];
}) {
  const { t, formatter } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [visibleCount, setVisibleCount] = useState(DICTIONARY_LIST_BATCH_SIZE);

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <View style={themedStyles.collocationHeader}>
        <Text className="text-xs font-bold uppercase tracking-wider text-text-muted">
          {t("dictionary:sections.collocations")}
        </Text>
        <Text
          className="text-xs text-text-secondary"
          style={themedStyles.collocationHeaderCount}
        >
          {t("dictionary:lists.count", {
            formattedCount: formatter.formatNumber(collocations.length),
          })}
        </Text>
      </View>

      <View
        testID="dictionary-collocation-list"
        style={themedStyles.collocationList}
      >
        {collocations
          .slice(0, visibleCount)
          .map((collocation, collocationIndex) => {
            const collocationDisplay = getCollocationDisplay(collocation);
            const pattern =
              collocationDisplay.pattern ||
              t("dictionary:entry.collocationFallback", {
                formattedNumber: formatter.formatNumber(collocationIndex + 1),
              });
            const translation = collocationDisplay.translation;
            const examples = Array.isArray(collocation.examples)
              ? collocation.examples
              : [];
            const hasExamples = examples.length > 0;
            const isExpanded = hasExamples && expandedIdx === collocationIndex;
            const exampleHint = hasExamples
              ? t("dictionary:collocation.examplesHint", {
                  count: examples.length,
                  formattedCount: formatter.formatNumber(examples.length),
                })
              : undefined;
            const summaryRow = (
              // Keep Android row geometry on a static child: NativeWind can
              // drop function-valued Pressable layout styles at runtime.
              <View
                testID={`dictionary-collocation-summary-${collocationIndex}`}
                style={[
                  themedStyles.collocationSummaryRow,
                  Boolean(translation) &&
                    themedStyles.collocationSummaryRowWithTranslation,
                ]}
              >
                <Text
                  className="text-[15px] font-medium text-text-primary"
                  numberOfLines={2}
                  style={themedStyles.collocationPattern}
                >
                  {pattern}
                </Text>

                {hasExamples ? (
                  <View style={themedStyles.collocationChevron}>
                    {isExpanded ? (
                      <ChevronDown size={15} color={colors.text.secondary} />
                    ) : (
                      <ForwardChevronIcon
                        size={15}
                        color={colors.text.secondary}
                      />
                    )}
                  </View>
                ) : null}
              </View>
            );

            return (
              <View
                key={`${pattern}-${collocationIndex}`}
                style={
                  collocationIndex > 0
                    ? themedStyles.collocationRowDivider
                    : undefined
                }
              >
                {hasExamples ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      isExpanded
                        ? "dictionary:collocation.hideExamples"
                        : "dictionary:collocation.showExamples",
                      { pattern },
                    )}
                    accessibilityHint={exampleHint}
                    accessibilityState={{ expanded: isExpanded }}
                    onPress={() =>
                      setExpandedIdx((currentIndex) =>
                        currentIndex === collocationIndex
                          ? null
                          : collocationIndex,
                      )
                    }
                    style={themedStyles.collocationPressable}
                  >
                    {summaryRow}
                  </Pressable>
                ) : (
                  summaryRow
                )}

                {translation ? (
                  <View
                    testID={`dictionary-collocation-translation-${collocationIndex}`}
                    style={themedStyles.collocationTranslation}
                  >
                    <RevealableTranslation text={translation} />
                  </View>
                ) : null}

                {isExpanded ? (
                  <View
                    testID={`dictionary-collocation-examples-${collocationIndex}`}
                    style={themedStyles.collocationExamples}
                  >
                    {examples.map((example, exampleIndex) => (
                      <View
                        key={`${pattern}-example-${exampleIndex}`}
                        style={[
                          themedStyles.collocationExample,
                          exampleIndex > 0 &&
                            themedStyles.collocationExampleDivider,
                        ]}
                      >
                        <ExampleLine
                          example={example}
                          separateEmbeddedTranslation
                        />
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })}
        <IncrementalListControl
          itemType="collocations"
          totalCount={collocations.length}
          visibleCount={visibleCount}
          testID="dictionary-collocation-show-more"
          onShowMore={() =>
            setVisibleCount((currentCount) =>
              Math.min(
                currentCount + DICTIONARY_LIST_BATCH_SIZE,
                collocations.length,
              ),
            )
          }
        />
      </View>
    </View>
  );
});

const EtymologySection = memo(function EtymologySection({
  etymology,
}: {
  etymology: any;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const [expanded, setExpanded] = useState(false);

  if (!etymology) return null;

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <TouchableOpacity
        className="flex-row items-center gap-2"
        onPress={() => setExpanded(!expanded)}
      >
        <Text className="text-xs">{expanded ? "-" : "+"}</Text>
        <Text className="text-xs uppercase text-text-muted tracking-wider">
          {t("dictionary:sections.wordOrigin")}
        </Text>
      </TouchableOpacity>
      {expanded ? (
        <View className="mt-2 p-3 bg-surface-raised rounded">
          <View className="flex-row flex-wrap gap-2">
            {etymology.century ? (
              <Text className="text-status-warning-fg text-xs">
                {etymology.century}
              </Text>
            ) : null}
            {etymology.origin ? (
              <Text className="text-text-primary text-sm">
                {t("dictionary:entry.origin", {
                  origin: etymology.origin,
                })}
              </Text>
            ) : null}
            {etymology.meaning ? (
              <Text className="text-text-secondary text-sm">
                {etymology.meaning}
              </Text>
            ) : null}
          </View>
          {etymology.note ? (
            <Text className="mt-2 text-text-muted text-xs">
              {etymology.note}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const VerbTable = ({ verbTable }: { verbTable: any }) => {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const [expanded, setExpanded] = useState(false);

  if (!verbTable) return null;

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <TouchableOpacity
        className="flex-row items-center gap-2"
        onPress={() => setExpanded(!expanded)}
      >
        <Text className="text-xs">{expanded ? "-" : "+"}</Text>
        <Text className="text-xs uppercase text-text-muted tracking-wider">
          {t("dictionary:sections.verbTable")}
        </Text>
      </TouchableOpacity>
      {expanded && (
        <View className="mt-2 p-3 bg-surface-raised rounded">
          {verbTable.lemma ? (
            <View
              className="mb-3 pb-2 border-b border-border"
              style={nativeWindFallbacks.borderBottomDefault}
            >
              <Text className="text-xs text-text-muted">
                {t("dictionary:sections.baseForm")}:{" "}
                <Text className="text-action-primary-bg font-bold">
                  {verbTable.lemma}
                </Text>
              </Text>
            </View>
          ) : null}
          {verbTable.simple_forms && verbTable.simple_forms.length > 0 && (
            <View className="mb-3">
              <Text className="text-text-secondary text-xs mb-1">
                {t("dictionary:sections.simpleForms")}
              </Text>
              <View className="grid grid-cols-2 gap-1">
                {verbTable.simple_forms
                  .slice(0, 6)
                  .map((f: any, fIdx: number) => (
                    <View key={fIdx} className="flex-row gap-2">
                      <Text className="text-text-muted w-20 text-xs">
                        {f.tense}
                      </Text>
                      <Text className="text-action-primary-bg text-xs">
                        {f.auxiliary && (
                          <Text className="text-text-secondary">
                            {f.auxiliary}{" "}
                          </Text>
                        )}
                        {f.form}
                      </Text>
                    </View>
                  ))}
              </View>
            </View>
          )}
          {verbTable.continuous_forms &&
            verbTable.continuous_forms.length > 0 && (
              <View>
                <Text className="text-text-secondary text-xs mb-1">
                  {t("dictionary:sections.continuousForms")}
                </Text>
                <View className="grid grid-cols-2 gap-1">
                  {verbTable.continuous_forms
                    .slice(0, 4)
                    .map((f: any, fIdx: number) => (
                      <View key={fIdx} className="flex-row gap-2">
                        <Text className="text-text-muted w-20 text-xs">
                          {f.tense}
                        </Text>
                        <Text className="text-action-primary-bg text-xs">
                          {f.auxiliary && (
                            <Text className="text-text-secondary">
                              {f.auxiliary}{" "}
                            </Text>
                          )}
                          {f.form}
                        </Text>
                      </View>
                    ))}
                </View>
              </View>
            )}
        </View>
      )}
    </View>
  );
};

const ThesaurusSection = memo(function ThesaurusSection({
  thesaurus,
}: {
  thesaurus: any;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const [expanded, setExpanded] = useState(false);

  if (!thesaurus) return null;

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <TouchableOpacity
        className="flex-row items-center gap-2"
        onPress={() => setExpanded(!expanded)}
      >
        <Text className="text-xs">{expanded ? "-" : "+"}</Text>
        <Text className="text-xs uppercase text-text-muted tracking-wider">
          {t("dictionary:sections.thesaurus")}
        </Text>
        {thesaurus.topic && (
          <Text className="text-text-secondary normal-case">
            ({thesaurus.topic})
          </Text>
        )}
      </TouchableOpacity>
      {expanded && (
        <View className="mt-2 p-3 bg-surface-raised rounded space-y-3">
          {thesaurus.entries && thesaurus.entries.length > 0 && (
            <View className="space-y-2">
              {thesaurus.entries.slice(0, 8).map((te: any, teIdx: number) => (
                <View
                  key={teIdx}
                  className="border-l-2 border-border pl-3"
                  style={nativeWindFallbacks.borderLeftDefault}
                >
                  <Text className="text-action-info-bg font-medium">
                    {te.word}
                  </Text>
                  {te.definition && (
                    <Text className="text-text-secondary text-sm">
                      - {te.definition}
                    </Text>
                  )}
                </View>
              ))}
            </View>
          )}
          {thesaurus.word_sets && thesaurus.word_sets.length > 0 && (
            <View className="flex-row flex-wrap gap-1 mt-2">
              {thesaurus.word_sets
                .slice(0, 20)
                .map((ws: string, wsIdx: number) => (
                  <View
                    key={wsIdx}
                    className="px-2 py-0.5 bg-surface-card rounded"
                  >
                    <Text className="text-text-secondary text-xs">{ws}</Text>
                  </View>
                ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
});

const ExtraExamplesSection = memo(function ExtraExamplesSection({
  examples,
}: {
  examples?: DictionaryExampleLike[];
}) {
  const { t, formatter } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [expanded, setExpanded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(DICTIONARY_LIST_BATCH_SIZE);

  if (!examples || examples.length === 0) return null;

  const handleToggle = () => {
    if (expanded) {
      setVisibleCount(DICTIONARY_LIST_BATCH_SIZE);
    }
    setExpanded((current) => !current);
  };

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <TouchableOpacity
        className="flex-row items-center gap-2"
        onPress={handleToggle}
      >
        <Text className="text-xs">{expanded ? "-" : "+"}</Text>
        <Text className="text-xs uppercase text-text-muted tracking-wider">
          {t("dictionary:sections.extraExamples")}
        </Text>
        <Text className="text-text-secondary text-xs">
          {t("dictionary:lists.count", {
            formattedCount: formatter.formatNumber(examples.length),
          })}
        </Text>
      </TouchableOpacity>
      {expanded ? (
        <View className="mt-2 p-3 bg-surface-raised rounded space-y-2">
          {examples.slice(0, visibleCount).map((example, idx) => (
            <View
              key={idx}
              testID="dictionary-extra-example-row"
              className="flex-row items-start gap-2"
              style={
                idx > 0 ? themedStyles.extraExampleSeparatedRow : undefined
              }
            >
              {example.source ? (
                <Text className="text-text-muted text-xs">
                  {example.source}
                </Text>
              ) : null}
              <View className="min-w-0 flex-1">
                <ExampleLine example={example} />
              </View>
            </View>
          ))}
          <IncrementalListControl
            itemType="extraExamples"
            totalCount={examples.length}
            visibleCount={visibleCount}
            testID="dictionary-extra-example-show-more"
            onShowMore={() =>
              setVisibleCount((currentCount) =>
                Math.min(
                  currentCount + DICTIONARY_LIST_BATCH_SIZE,
                  examples.length,
                ),
              )
            }
          />
        </View>
      ) : null}
    </View>
  );
});

const DictionaryEntryDetails = memo(function DictionaryEntryDetails({
  entry,
  onLookupTerm,
  sourceTerm,
}: {
  entry: any;
  onLookupTerm?: LookupTermHandler;
  sourceTerm: string;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <>
      <MediaSection assets={entry.assets || []} />

      {entry.phrasal_verbs && entry.phrasal_verbs.length > 0 && (
        <PhrasalVerbs
          phrasalVerbs={entry.phrasal_verbs}
          sourceTerm={sourceTerm}
          onLookupTerm={onLookupTerm}
        />
      )}

      <PhraseList
        title={t("dictionary:sections.phrases")}
        phrases={entry.phrases || []}
      />
      <PhraseList
        title={t("dictionary:sections.idioms")}
        phrases={entry.idioms || []}
      />

      {entry.related_terms && entry.related_terms.length > 0 && (
        <View
          className="mt-4 pt-4 border-t border-border"
          style={nativeWindFallbacks.borderTopDefault}
        >
          <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
            {t("dictionary:sections.relatedTerms")}
          </Text>
          <RelatedTerms
            terms={entry.related_terms}
            sourceTerm={sourceTerm}
            onLookupTerm={onLookupTerm}
          />
        </View>
      )}

      <LinksSection
        links={entry.links || []}
        sourceTerm={sourceTerm}
        onLookupTerm={onLookupTerm}
      />

      <EtymologySection etymology={entry.etymology} />

      {entry.collocations && entry.collocations.length > 0 && (
        <Collocations
          key={`${sourceTerm}-${entry.collocations.length}`}
          collocations={entry.collocations || []}
        />
      )}
      <VerbTable verbTable={entry.verb_table} />
      <ThesaurusSection thesaurus={entry.thesaurus} />
      <ExtraExamplesSection
        key={`${sourceTerm}-${entry.extra_examples?.length || 0}`}
        examples={entry.extra_examples || []}
      />
    </>
  );
});

const DictionaryResults = memo(function DictionaryResults({
  word,
  entries = [],
  onLookupTerm,
  variant = "card",
  compact = false,
}: {
  word: string;
  source: string;
  entries: any[];
  onLookupTerm?: LookupTermHandler;
  variant?: "card" | "plain";
  compact?: boolean;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [visibleSenseCounts, setVisibleSenseCounts] = useState<
    Record<string, number>
  >({});
  const [expandedDetailEntries, setExpandedDetailEntries] = useState<
    Record<string, boolean>
  >({});

  const plain = variant === "plain";
  if (!entries || entries.length === 0) {
    return (
      <View
        className={
          plain ? "py-4" : "p-4 bg-surface-raised border border-border rounded"
        }
        style={plain ? undefined : nativeWindFallbacks.borderDefault}
      >
        <Text className="text-text-muted">
          {t("dictionary:status.loadingFor", { word })}
        </Text>
      </View>
    );
  }

  return (
    <View className="space-y-4">
      {entries.map((entry, idx) => {
        const sourceTerm = word || entry.headword || "";
        const senses = Array.isArray(entry.senses) ? entry.senses : [];
        const senseWindowKey = `${sourceTerm}:${idx}`;
        const visibleSenseCount =
          visibleSenseCounts[senseWindowKey] ?? DICTIONARY_INITIAL_SENSE_COUNT;
        const detailEntryKey = `${sourceTerm}:${idx}`;
        const isHeavyEntry =
          getDictionaryEntryItemCount(entry) >
          DICTIONARY_HEAVY_ENTRY_ITEM_LIMIT;
        const areDetailsVisible =
          !isHeavyEntry || Boolean(expandedDetailEntries[detailEntryKey]);
        return (
          <View
            key={idx}
            className={
              plain
                ? undefined
                : "bg-surface-card border border-border rounded-lg overflow-hidden"
            }
            style={plain ? undefined : nativeWindFallbacks.borderDefault}
          >
            <EntryHeader entry={entry} plain={plain} compact={compact} />

            <View
              className={plain ? "py-4 space-y-4" : "p-4 space-y-4"}
              style={compact ? dictionaryLayoutStyles.compactBody : undefined}
            >
              {senses
                .slice(0, visibleSenseCount)
                .map((sense: any, sIdx: number) => (
                  <SenseItem
                    key={`${sourceTerm}:${sIdx}`}
                    sense={sense}
                    index={sIdx + 1}
                    sourceTerm={sourceTerm}
                    onLookupTerm={onLookupTerm}
                  />
                ))}
              <IncrementalListControl
                batchSize={DICTIONARY_SENSE_BATCH_SIZE}
                itemType="senses"
                totalCount={senses.length}
                visibleCount={visibleSenseCount}
                testID={`dictionary-sense-show-more-${idx}`}
                onShowMore={() =>
                  setVisibleSenseCounts((current) => ({
                    ...current,
                    [senseWindowKey]: Math.min(
                      visibleSenseCount + DICTIONARY_SENSE_BATCH_SIZE,
                      senses.length,
                    ),
                  }))
                }
              />

              {isHeavyEntry && !areDetailsVisible ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={t("dictionary:actions.showDetailsFor", {
                    term: sourceTerm,
                  })}
                  onPress={() =>
                    setExpandedDetailEntries((current) => ({
                      ...current,
                      [detailEntryKey]: true,
                    }))
                  }
                  style={themedStyles.detailDisclosure}
                  testID={`dictionary-details-show-more-${idx}`}
                >
                  <Text className="text-sm font-medium text-action-primary-bg">
                    {t("dictionary:actions.showDetails")}
                  </Text>
                </TouchableOpacity>
              ) : null}

              {areDetailsVisible ? (
                <DictionaryEntryDetails
                  entry={entry}
                  sourceTerm={sourceTerm}
                  onLookupTerm={onLookupTerm}
                />
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
});

const styles = createThemedStyles(({ colors }) => ({
  collocationHeader: {
    alignItems: "center",
    flexDirection: "row",
    marginBottom: 6,
  },
  collocationHeaderCount: {
    marginStart: 6,
  },
  collocationList: {
    borderBottomColor: colors.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border.subtle,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  collocationRowDivider: {
    borderTopColor: colors.border.subtle,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  collocationPressable: {
    overflow: "hidden",
  },
  collocationSummaryRow: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 44,
    paddingBottom: 8,
    paddingHorizontal: 2,
    paddingTop: 8,
    width: "100%",
  },
  collocationSummaryRowWithTranslation: {
    minHeight: 32,
    paddingBottom: 0,
    paddingTop: 6,
  },
  collocationPattern: {
    flex: 1,
    lineHeight: 20,
    minWidth: 0,
  },
  collocationChevron: {
    alignItems: "center",
    justifyContent: "center",
    marginStart: 6,
    width: 20,
  },
  collocationExamples: {
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 2,
  },
  collocationTranslation: {
    paddingBottom: 4,
    paddingHorizontal: 4,
  },
  collocationExample: {
    paddingHorizontal: 4,
    paddingVertical: 10,
  },
  collocationExampleDivider: {
    borderTopColor: colors.border.default,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  incrementalListControl: {
    alignItems: "center",
    borderTopColor: colors.border.subtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    justifyContent: "center",
    paddingHorizontal: 8,
    paddingVertical: 10,
  },
  incrementalListRemaining: {
    marginStart: 6,
  },
  detailDisclosure: {
    alignItems: "center",
    borderColor: colors.border.subtle,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  extraExampleSeparatedRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border.default,
    marginTop: 10,
    paddingTop: 10,
  },
}));

export default DictionaryResults;
