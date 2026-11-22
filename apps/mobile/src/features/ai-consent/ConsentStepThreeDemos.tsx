import { useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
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
import {
  consentSamplePhrase,
  ConsentPhrasePassage,
} from "./ConsentPhrasePassage";
import { ConsentDemoPhone, useConsentDemoViewport } from "./ConsentDemoPhone";
import { useConsentSampleAutoplay } from "./useConsentSampleAutoplay";

const ignore = () => {};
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
  const { viewport, onScreenLayout } = useConsentDemoViewport();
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
  const motion = useModalSheetMotion(
    lookup,
    () => setLookup(false),
    viewport.height,
  );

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
    <ConsentDemoPhone
      onScreenLayout={onScreenLayout}
      testID="consent-phrase-phone"
    >
      <ScrollView
        accessibilityElementsHidden={motion.backdropVisible}
        importantForAccessibility={
          motion.backdropVisible ? "no-hide-descendants" : "auto"
        }
        contentContainerStyle={style.rail}
      >
        <Text style={style.hint}>
          {t("settings:aiConsent.demo.phraseHint")}
        </Text>
        <ConsentPhrasePassage onLookup={explainPhrase} />
      </ScrollView>
      <PodcastSheetFrame
        embedded
        motion={motion}
        maxHeight="85%"
        testIDPrefix="consent-phrase"
      >
        <View style={style.lookupSheet}>
          <View style={style.lookupHeader}>
            <View style={style.lookupTerm}>
              <DictionaryModalHeader
                selectedWord={consentSamplePhrase}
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
                selectedWord={consentSamplePhrase}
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
    </ConsentDemoPhone>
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
  height,
}: Pick<NativeBottomSheetProps, "children" | "visible" | "onDismiss"> & {
  height: number;
}) {
  const motion = useModalSheetMotion(visible, onDismiss, height);
  const lastOpenPanel = useRef(children);
  // Apply/Close unset the panel state before its slide-out finishes.
  if (visible) lastOpenPanel.current = children;

  return (
    <PodcastSheetFrame
      embedded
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
  const { viewport, onScreenLayout } = useConsentDemoViewport();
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
    <ConsentDemoPhone
      onScreenLayout={onScreenLayout}
      testID="consent-library-phone"
    >
      <LibraryCollectionOrganizerSurface
        state={state}
        sourceType="reading"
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
        renderPresentation={({ trigger, sheet }) => (
          <>
            <ScrollView
              accessibilityElementsHidden={sheet.visible}
              importantForAccessibility={
                sheet.visible ? "no-hide-descendants" : "auto"
              }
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
                action={trigger}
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
            <ConsentLibrarySheet
              visible={sheet.visible}
              onDismiss={sheet.onDismiss}
              height={viewport.height}
            >
              {sheet.children}
            </ConsentLibrarySheet>
          </>
        )}
      />
    </ConsentDemoPhone>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  rail: {
    paddingHorizontal: 24,
    paddingTop: 14,
    paddingBottom: 20,
  },
  hint: {
    color: colors.text.secondary,
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 24,
  },
  sceneTitle: {
    color: colors.text.primary,
    fontSize: 24,
    lineHeight: 33,
    fontFamily: "Merriweather-Bold",
    marginBottom: 8,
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
