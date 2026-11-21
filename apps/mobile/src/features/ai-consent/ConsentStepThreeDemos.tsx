import { useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { X } from "lucide-react-native";
import { useReducedMotion } from "react-native-reanimated";
import type {
  LibraryCollectionAIBook,
  LibraryCollectionAIPreviewResponse,
} from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  libraryCollectionOrganizerExamples,
  libraryCollectionOrganizerTitle,
  normalizeExplanationLocale,
  type ExplanationLocale,
} from "@lumoralingo/shared";
import { useSettingsStore } from "@lumoralingo/store";

import {
  DictionaryExplanationSection,
  DictionaryModalHeader,
} from "../../components/DictionaryModal";
import { GeneratedCover } from "../../components/GeneratedCover";
import { LibraryCollectionFilter } from "../../components/library/LibraryCollectionFilter";
import type { NativeBottomSheetProps } from "../../components/ui/NativeBottomSheet.types";
import { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { createMobileExplanationStore } from "../../contextualLookup/mobileExplanationStore";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { PodcastSheetFrame } from "../../features/podcast/PodcastSheetFrame";
import {
  LibraryCollectionOrganizerSurface,
  type LibraryCollectionOrganizerSurfaceState,
} from "../../features/sources/screens/LibraryCollectionOrganizerSurface";
import {
  getConsentPhraseExplanation,
  type ConsentPhraseExplanationStyle,
} from "./consentPhraseExplanations";
import { useConsentSampleAutoplay } from "./useConsentSampleAutoplay";

const ignore = () => {};
const phrase = "spill the beans";
// Authored English study material, not UI copy.
const chapter = {
  number: "Chapter 1",
  heading: "The surprise",
  opening:
    "Leo hid the birthday cake on the top shelf. His sister had already hung the paper lanterns.",
  quoteStart: "“Don’t",
  quoteEnd: "before Maya gets here,” he said.",
  ending: "Just then, they heard a key turn in the lock.",
};
const sampleChunkCount = 12;
const sampleChunkIntervalMs = { default: 120, simple: 175, deep: 175 };

type SampleResponse = {
  id: string;
  style: ConsentPhraseExplanationStyle;
  text: string;
};

export function ConsentPhraseDemo({
  sampleExplanationLocale,
}: {
  sampleExplanationLocale: ExplanationLocale | null;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const { height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const selectedLocale = useSettingsStore((state) => state.explanationLocale);
  const locale = normalizeExplanationLocale(
    sampleExplanationLocale ?? selectedLocale,
  );
  const [lookup, setLookup] = useState(false);
  const [response, setResponse] = useState<SampleResponse | null>(null);
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const [explanationStore] = useState(createMobileExplanationStore);
  const responseNumber = useRef(0);
  const explanationScroll = useRef<ScrollView>(null);
  const motion = useModalSheetMotion(lookup, () => setLookup(false), height);

  const startExplanation = (nextStyle: ConsentPhraseExplanationStyle) => {
    const id = `consent-phrase:${++responseNumber.current}`;
    explanationStore.reset(id);
    setResponse({
      id,
      style: nextStyle,
      text: getConsentPhraseExplanation(nextStyle, locale),
    });
    setLookup(true);
  };
  const { start: explainPhrase } = useConsentSampleAutoplay(() =>
    startExplanation("default"),
  );

  // Only feed authored sample text into the real paced renderer. Do not mount
  // the lookup controller, which would call the explanation provider.
  useEffect(() => {
    if (!lookup || !response || reducedMotion) return;
    const characters = Array.from(response.text);
    const chunkSize = Math.ceil(characters.length / sampleChunkCount);
    let offset = 0;
    const timer = setInterval(() => {
      if (explanationStore.getResponseId() !== response.id) return;
      explanationStore.append(
        characters.slice(offset, offset + chunkSize).join(""),
      );
      offset += chunkSize;
      if (offset >= characters.length) {
        clearInterval(timer);
        setFinishedId(response.id);
      }
    }, sampleChunkIntervalMs[response.style]);
    return () => clearInterval(timer);
  }, [explanationStore, lookup, reducedMotion, response]);

  const result =
    response && (reducedMotion || finishedId === response.id)
      ? response.text
      : null;

  return (
    <>
      <ScrollView contentContainerStyle={style.rail}>
        <Text style={style.hint}>
          {t("settings:aiConsent.demo.phraseHint")}
        </Text>
        <View style={style.chapter}>
          <Text style={style.kicker}>{chapter.number}</Text>
          <Text accessibilityRole="header" style={style.sceneTitle}>
            {chapter.heading}
          </Text>
          <Text style={style.prose}>{chapter.opening}</Text>
          <Text style={style.prose}>
            {chapter.quoteStart}{" "}
            <Text
              accessibilityRole="button"
              accessibilityLabel={phrase}
              onPress={explainPhrase}
              style={style.phrase}
            >
              {phrase}
            </Text>{" "}
            {chapter.quoteEnd}
          </Text>
          <Text style={style.prose}>{chapter.ending}</Text>
        </View>
      </ScrollView>
      <PodcastSheetFrame
        motion={motion}
        maxHeight="85%"
        testIDPrefix="consent-phrase"
      >
        <View style={style.lookupSheet}>
          <View style={style.lookupHeader}>
            <View style={style.lookupTerm}>
              <DictionaryModalHeader
                selectedWord={phrase}
                allowPronunciation={false}
                isPlaying={false}
                onPlayAudio={ignore}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common:actions.close")}
              onPress={motion.close}
              style={style.close}
            >
              <X size={20} color={colors.text.primary} />
            </Pressable>
          </View>
          <ScrollView ref={explanationScroll} style={style.explanation}>
            {response && (
              <DictionaryExplanationSection
                selectedWord={phrase}
                contextExplanation={result}
                explanationResponseId={response.id}
                explanationStore={explanationStore}
                revealKey={response.id}
                isExplaining={lookup && !result}
                generatedImage={null}
                isGeneratingImage={false}
                imagePrompt={null}
                explainStyle={response.style}
                onExplainStyle={(nextStyle) => {
                  if (nextStyle === "simple" || nextStyle === "deep") {
                    startExplanation(nextStyle);
                  }
                }}
                onGenerateImage={ignore}
                onScrollToTop={() =>
                  explanationScroll.current?.scrollTo({ y: 0, animated: false })
                }
              />
            )}
          </ScrollView>
        </View>
      </PodcastSheetFrame>
    </>
  );
}

// These titles and names are part of the fixed demo inventory.
const sampleBooks: LibraryCollectionAIBook[] = [
  ["lantern", "The Last Lantern", "Eva Park"],
  ["train", "The Midnight Train", "Noah Vale"],
  ["coast", "Along the Coast", "Maya Chen"],
  ["weather", "A Guide to Clouds", "Lena Cruz"],
].map(([item_id, title, author]) => ({ item_id, title, author }));

type Collections = NonNullable<
  LibraryCollectionAIPreviewResponse["collections"]
>;

function ConsentLibrarySheet({
  children,
  visible,
  onDismiss,
}: NativeBottomSheetProps) {
  const { height } = useWindowDimensions();
  const motion = useModalSheetMotion(visible, onDismiss, height);
  const lastOpenPanel = useRef(children);
  // Keep the sample dismissible via Back, even when it opens on a proposal.
  // Apply/Close unset the panel state before its slide-out finishes.
  if (visible) lastOpenPanel.current = children;

  return (
    <PodcastSheetFrame
      motion={motion}
      maxHeight="85%"
      testIDPrefix="consent-library-organizer"
    >
      {lastOpenPanel.current}
    </PodcastSheetFrame>
  );
}

export function ConsentLibraryDemo() {
  const { t } = useI18n();
  const style = useThemedStyles(styles);
  const [phase, setPhase] = useState<"closed" | "prompt" | "initial-preview">(
    "closed",
  );
  const [instruction, setInstruction] = useState("");
  const [applied, setApplied] = useState<Collections>([]);
  const [activeCollectionKey, setCollection] = useState<string | null>(null);
  const examples = libraryCollectionOrganizerExamples("reading", t);
  const { cancel: cancelAutoplay } = useConsentSampleAutoplay(() => {
    setInstruction(examples[0].instruction);
    setPhase("initial-preview");
  });
  const exampleIndex = examples.findIndex(
    (example) => example.instruction === instruction.trim(),
  );
  const labels =
    exampleIndex === 1
      ? ["Intermediate", "Beginner"]
      : exampleIndex === 2
        ? ["Fiction", "Nonfiction"]
        : ["Mystery", "Travel & nature"];
  const summaries =
    exampleIndex === 1
      ? ["Stories with longer chapters", "Short, approachable reads"]
      : exampleIndex === 2
        ? ["Novels and short stories", "Travel writing and field guides"]
        : ["Secrets, clues, and suspense", "Places and the natural world"];
  const collections: Collections = [
    sampleBooks.slice(0, 2),
    sampleBooks.slice(2),
  ].map((items, index) => ({
    candidate_key: `sample:${index}`,
    title: labels[index],
    summary: summaries[index],
    item_ids: items.map((item) => item.item_id),
    item_count: items.length,
    items,
  }));
  const title = libraryCollectionOrganizerTitle(
    "reading",
    applied.length ? "reorganize" : "initial",
    t,
  );
  const state: LibraryCollectionOrganizerSurfaceState =
    phase === "initial-preview"
      ? {
          phase,
          title,
          preview: {
            schema_version: "1.0",
            source_id: "builtin:reading:local",
            inventory_fingerprint: "sample-shelf",
            model: "sample",
            instruction: instruction.trim(),
            collections,
            unclassified_items: [],
          },
        }
      : phase === "prompt"
        ? {
            phase,
            title,
            instruction,
            error: null,
            previewDisabled: !instruction.trim(),
          }
        : { phase };
  const books =
    applied.find(
      (collection) => collection.candidate_key === activeCollectionKey,
    )?.items ?? sampleBooks;

  return (
    <ScrollView
      contentContainerStyle={style.rail}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={style.hint}>
        {applied.length
          ? t("settings:aiConsent.demo.libraryFilterHint")
          : t("settings:aiConsent.demo.libraryHint")}
      </Text>
      <Text accessibilityRole="header" style={style.sceneTitle}>
        {t("navigation:dashboard.collections.reading.title")}
      </Text>
      <LibraryCollectionFilter
        activeCollectionKey={activeCollectionKey}
        itemCount={sampleBooks.length}
        onSelect={setCollection}
        options={applied.map((collection) => ({
          key: collection.candidate_key,
          label: collection.title,
          count: collection.item_count,
        }))}
        action={
          <LibraryCollectionOrganizerSurface
            state={state}
            sourceType="reading"
            SheetComponent={ConsentLibrarySheet}
            trigger={{
              disabled: false,
              label: t(
                applied.length
                  ? "sources:organizer.trigger.reorganize"
                  : "sources:organizer.trigger.organize",
              ),
            }}
            actions={{
              open: () => {
                cancelAutoplay();
                setPhase("prompt");
              },
              close: () => setPhase("closed"),
              changeInstruction: setInstruction,
              editInstruction: () => setPhase("prompt"),
              previewInitial: () => {
                Keyboard.dismiss();
                setPhase("initial-preview");
              },
              applyInitialPreview: () => {
                setApplied(collections);
                setCollection(null);
                setPhase("closed");
              },
              applyPendingPreview: ignore,
              retryPendingPreview: ignore,
              openSettings: ignore,
            }}
          />
        }
      />
      <View style={style.shelf}>
        {books.map((book) => (
          <View key={book.item_id} style={style.book}>
            <View style={style.bookCover}>
              <GeneratedCover
                title={book.title}
                glyph={book.title[0]}
                maxFontSizeMultiplier={1}
              />
            </View>
            <Text style={style.bookAuthor}>{book.author}</Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  rail: {
    width: "100%",
    maxWidth: 512,
    alignSelf: "center",
    paddingHorizontal: 24,
    paddingTop: 10,
    paddingBottom: 20,
  },
  hint: {
    color: colors.text.secondary,
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 24,
  },
  chapter: { gap: 16 },
  kicker: {
    color: colors.text.muted,
    fontSize: 12,
    letterSpacing: 1,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  sceneTitle: {
    color: colors.text.primary,
    fontSize: 24,
    lineHeight: 33,
    fontFamily: "Merriweather-Bold",
    marginBottom: 8,
  },
  prose: {
    color: colors.text.primary,
    fontFamily: "Merriweather",
    fontSize: 18,
    lineHeight: 34,
  },
  phrase: {
    backgroundColor: rgbaToken(colors.learning.phraseHighlightBgRgb, 0.18),
    textDecorationLine: "underline",
    textDecorationColor: colors.learning.phraseHighlightBorder,
  },
  lookupSheet: { flexShrink: 1 },
  lookupHeader: { flexDirection: "row", alignItems: "center", paddingEnd: 12 },
  lookupTerm: { flex: 1 },
  close: {
    height: 44,
    width: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  explanation: { flexGrow: 0, flexShrink: 1 },
  shelf: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: 16,
  },
  book: { width: "48%", gap: 6 },
  bookCover: {
    width: "100%",
    aspectRatio: 2 / 3,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    overflow: "hidden",
  },
  bookAuthor: { color: colors.text.secondary, fontSize: 12 },
}));
