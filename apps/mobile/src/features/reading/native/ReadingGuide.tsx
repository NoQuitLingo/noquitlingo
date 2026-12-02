import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  createReadingWordWise,
  normalizeReadingLookupText,
  ReadingWordWiseContext,
  toDictionaryDisplayEntry,
  type Collocation,
  type InspectorData,
} from "@lumoralingo/shared";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DictionaryModal } from "../../../components/DictionaryModal";
import { CompactHeaderButton } from "../../../components/ui/CompactHeaderButton";
import { ForwardChevronIcon } from "../../../components/ui/DirectionalIcons";
import { mobileStorage } from "../../../lib/mmkvStorage";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { MobileReadingToolbar } from "./MobileReadingToolbar";
import { NativeSentence } from "./NativeSentence";
import { ReadingLexicalGestureContext } from "./ReadingLexicalGestureContext";
import type { ReadingToolbarTarget } from "./ReadingToolbarSpotlight";
import { ReadingTocSheet } from "./ReadingTocSheet";
import type { MobileReaderChromeState } from "./readerMode";

// Retain the original storage key for installations that already saw the guide.
const READING_GUIDE_SEEN_KEY = "lumoralingo:reading-guide:v1:dismissed";

function markReadingGuideSeen() {
  mobileStorage.setItem(READING_GUIDE_SEEN_KEY, "1");
}

export function useReadingGuide(canAutoOpen: boolean) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (canAutoOpen && !mobileStorage.getItem(READING_GUIDE_SEEN_KEY)) {
      setVisible(true);
    }
  }, [canAutoOpen]);

  const open = useCallback(() => setVisible(true), []);
  const dismiss = useCallback(() => setVisible(false), []);

  return { visible, open, dismiss };
}

const practiceWord = "lantern";
const practicePhrase = "stone bridge";
const practicePassage = "A lantern lit the stone bridge.";
const nextPracticePassage = "We followed the river home.";
const practiceCollocations: Collocation[] = [
  { text: practicePhrase, start_word_idx: 4, end_word_idx: 5 },
];
const practiceWordbook = new Set([practiceWord]);
const markedPracticePhrase = new Set([practicePhrase]);
const practiceSource = "reading-guide-practice";
const practiceSources = ["practice-chapter-one", "practice-chapter-two"];
const practiceGlosses = new Map([
  [practiceWord, "small lamp"],
  [practicePhrase, "stone crossing"],
]);

type GuideStep =
  | ReadingToolbarTarget
  | "lookup"
  | "mark"
  | "hold"
  | "known"
  | "hideWordWise"
  | "showWordWiseAgain";

const toolTargets: Partial<Record<GuideStep, ReadingToolbarTarget>> = {
  highlights: "highlights",
  wordWise: "wordWise",
  hideWordWise: "wordWise",
  showWordWiseAgain: "wordWise",
  marker: "marker",
  contents: "contents",
  more: "more",
};
const prompts: Record<GuideStep, MessageKey> = {
  highlights: "reading:guide.highlightsDescription",
  wordWise: "reading:guide.wordWiseInstruction",
  hideWordWise: "reading:guide.wordWiseHideInstruction",
  showWordWiseAgain: "reading:guide.wordWiseRestoreInstruction",
  lookup: "reading:guide.tapLookup",
  marker: "reading:guide.markerDescription",
  mark: "reading:guide.tapMark",
  hold: "reading:guide.hold",
  known: "reading:guide.doubleTap",
  contents: "reading:guide.contentsDescription",
  more: "reading:guide.moreDescription",
};

interface ReadingGuideProps {
  readerChromeState: MobileReaderChromeState;
  hasContents: boolean;
  onOpenSentenceStudy?: () => void;
  onDismiss: () => void;
}

export function ReadingGuide(props: ReadingGuideProps) {
  const [session, restart] = useReducer((value: number) => value + 1, 0);

  return (
    <Modal
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      onShow={markReadingGuideSeen}
      onRequestClose={props.onDismiss}
    >
      <ReadingGuideSession key={session} {...props} onRestart={restart} />
    </Modal>
  );
}

function ReadingGuideSession({
  readerChromeState,
  hasContents,
  onOpenSentenceStudy,
  onDismiss,
  onRestart,
}: ReadingGuideProps & { onRestart: () => void }) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(guideStyles);
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<GuideStep>("highlights");
  const [highlightsOn, setHighlightsOn] = useState(false);
  const [markerOn, setMarkerOn] = useState(false);
  const [marked, setMarked] = useState(false);
  const [known, setKnown] = useState(false);
  const [lookupVisible, setLookupVisible] = useState(false);
  const [tocVisible, setTocVisible] = useState(false);
  const [chapterId, setChapterId] = useState(practiceSources[0]);
  const firstChapter = chapterId === practiceSources[0];
  const practiceText = firstChapter ? practicePassage : nextPracticePassage;
  const wordWiseOn =
    step === "hideWordWise" || step === "contents" || step === "more";
  const [wordWise] = useState(() =>
    createReadingWordWise(async (items) => ({
      items: items.map(({ id, term }) => {
        const gloss = practiceGlosses.get(term);
        return gloss
          ? { id, gloss, status: "ready" }
          : { id, status: "unavailable" };
      }),
    })),
  );
  useEffect(() => {
    wordWise.setVisibleRange({ start: 0, end: 1 });
    return () => wordWise.configure({ active: false, autoEnabled: false });
  }, [wordWise]);
  useEffect(() => {
    wordWise.configure({ active: true, autoEnabled: wordWiseOn });
  }, [wordWise, wordWiseOn]);

  const hasGesture =
    step === "lookup" || step === "mark" || step === "hold" || step === "known";
  const practiceActive = hasGesture && !lookupVisible;
  const practiceReadable = practiceActive || (wordWiseOn && firstChapter);
  const activeTool = toolTargets[step] ?? null;
  const practiceToc = hasContents
    ? practiceSources.map((id, index) => ({
        id,
        source_id: id,
        title: t("reading:library.labels.chapterNumber", {
          number: formatter.formatNumber(index + 1),
        }),
      }))
    : [];

  const onWordPress = (word: string) => {
    if (!practiceActive || normalizeReadingLookupText(word) !== practicePhrase)
      return;
    if (step === "lookup") {
      setLookupVisible(true);
    } else if (step === "mark") {
      setMarked(true);
      wordWise.reveal(practicePhrase, practicePassage);
      setStep("hold");
    }
  };

  const closeLookup = () => {
    if (!lookupVisible) return;
    setLookupVisible(false);
    setStep(step === "lookup" ? "marker" : "known");
  };
  const closeContents = () => {
    setTocVisible(false);
    setStep("more");
  };

  return (
    <View
      accessibilityViewIsModal
      onAccessibilityEscape={onDismiss}
      style={styles.overlay}
      testID="reading-guide"
    >
      <View
        style={[
          styles.panel,
          {
            paddingTop: insets.top,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
        testID="reading-guide-panel"
      >
        <MobileReadingToolbar
          readerChromeState={readerChromeState}
          isContentReviewMode={false}
          effectiveMarkerModeEnabled={markerOn}
          readingSentenceStudySourceId={
            onOpenSentenceStudy ? practiceSource : null
          }
          showHighlights={highlightsOn}
          wordWiseEnabled={wordWiseOn}
          tocItemsCount={practiceToc.length}
          tocNavigableCount={practiceToc.length}
          guideTarget={activeTool}
          onBack={onDismiss}
          onToggleHighlights={() => {
            setHighlightsOn(true);
            setStep("lookup");
          }}
          onToggleWordWise={() => {
            switch (step) {
              case "wordWise":
                setStep("hideWordWise");
                break;
              case "hideWordWise":
                setStep("showWordWiseAgain");
                break;
              case "showWordWiseAgain":
                setStep(hasContents ? "contents" : "more");
                break;
            }
          }}
          onToggleMarkerMode={() => {
            setMarkerOn(true);
            setStep("mark");
          }}
          onOpenToc={() => setTocVisible(true)}
          onDismissMore={onDismiss}
          onOpenGuide={onRestart}
          onOpenSentenceStudy={() => {
            onDismiss();
            onOpenSentenceStudy?.();
          }}
        />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scene}
          bounces={false}
        >
          <View style={styles.column}>
            <View style={styles.prompt}>
              <Text
                accessibilityLiveRegion="polite"
                style={styles.instruction}
                testID="reading-guide-instruction"
              >
                {t(
                  step === "more" && onOpenSentenceStudy
                    ? "reading:guide.moreWithStudyDescription"
                    : prompts[step],
                )}
              </Text>
              <CompactHeaderButton
                accessibilityLabel={t("reading:guide.skip")}
                variant="icon"
                onPress={onDismiss}
                testID="reading-guide-skip"
              >
                <ForwardChevronIcon color={colors.text.secondary} size={17} />
              </CompactHeaderButton>
            </View>
            <View
              accessible={!practiceReadable}
              accessibilityLabel={practiceReadable ? undefined : practiceText}
              accessibilityRole={practiceReadable ? undefined : "text"}
              style={styles.practice}
              testID="reading-guide-practice"
            >
              <View
                pointerEvents={practiceActive ? "auto" : "none"}
                accessibilityElementsHidden={!practiceReadable}
                importantForAccessibility={
                  practiceReadable ? "auto" : "no-hide-descendants"
                }
              >
                <ReadingWordWiseContext.Provider value={wordWise}>
                  <ReadingLexicalGestureContext.Provider
                    value={{
                      lookup: (word) => {
                        if (
                          practiceActive &&
                          step === "hold" &&
                          normalizeReadingLookupText(word) === practicePhrase
                        ) {
                          setLookupVisible(true);
                        }
                      },
                      markKnown: (word) => {
                        if (
                          practiceActive &&
                          step === "known" &&
                          normalizeReadingLookupText(word) === practicePhrase
                        ) {
                          setMarked(false);
                          setKnown(true);
                          wordWise.dismiss(practicePhrase);
                          setStep("wordWise");
                        }
                      },
                    }}
                  >
                    <NativeSentence
                      text={practiceText}
                      sentenceIndex={firstChapter ? 0 : 1}
                      compactSpacing
                      showHighlights={highlightsOn}
                      highlightSet={practiceWordbook}
                      studyPhraseSet={marked ? markedPracticePhrase : undefined}
                      knownWords={known ? markedPracticePhrase : undefined}
                      collocations={
                        firstChapter ? practiceCollocations : undefined
                      }
                      useReaderMarkerHighlights={false}
                      onWordPress={onWordPress}
                    />
                  </ReadingLexicalGestureContext.Provider>
                </ReadingWordWiseContext.Provider>
              </View>
            </View>
          </View>
        </ScrollView>
      </View>
      <ReadingGuideDictionary visible={lookupVisible} onClose={closeLookup} />
      <ReadingTocSheet
        visible={tocVisible}
        toc={practiceToc}
        currentSourceId={chapterId}
        onClose={closeContents}
        onSelectSourceId={(id) => {
          setChapterId(id);
          closeContents();
        }}
      />
    </View>
  );
}

const ignore = () => undefined;

function ReadingGuideDictionary({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const label = t("dictionary:lookup.dictionary");
  const inspector = useMemo<InspectorData>(() => {
    const entry = toDictionaryDisplayEntry({
      headword: practicePhrase,
      senses: [
        {
          definition: "A bridge made of stone.",
          examples: [{ text: practicePassage }],
        },
      ],
    });
    return {
      word: practicePhrase,
      found: Boolean(entry),
      dictionaryState: "ready",
      lookupPolicy: "local-only",
      sources: [
        {
          sourceId: practiceSource,
          displayName: label,
          found: Boolean(entry),
          entries: entry ? [entry] : [],
        },
      ],
    };
  }, [label]);

  return (
    <DictionaryModal
      visible={visible}
      onClose={onClose}
      inspectorData={inspector}
      selectedWord={practicePhrase}
      currentSentenceContext={practicePassage}
      contextExplanation={null}
      isInspecting={false}
      isExplaining={false}
      explainStyle="default"
      generatedImage={null}
      isGeneratingImage={false}
      imagePrompt={null}
      onExplainStyle={ignore}
      onGenerateImage={ignore}
      onMarkAsKnown={ignore}
      showVocabularyActions={false}
    />
  );
}

const guideStyles = createThemedStyles(({ colors }) => ({
  overlay: {
    flex: 1,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.72),
  },
  panel: {
    flexShrink: 1,
    backgroundColor: colors.surface.canvas,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    borderCurve: "continuous",
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scene: {
    paddingTop: 10,
    paddingHorizontal: 16,
    paddingBottom: 4,
    alignItems: "center",
  },
  column: { width: "100%", maxWidth: 480 },
  prompt: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  instruction: {
    flex: 1,
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
  },
  practice: {
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border.default,
    paddingTop: 10,
  },
}));
