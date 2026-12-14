import React from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  InteractionManager,
  Platform,
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type TextLayoutEvent,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import {
  createReadingLexicalGesture,
  isReadingLookupEligible,
  ReadingWordWiseContext,
  normalizeReadingLookupText,
  resolveReadingLookupText,
  type Collocation,
  type ContentInlineSpan,
  type ReadingWordWiseController,
  type ReadingReviewTarget,
  type SourceTextAlign,
} from "@lumoralingo/shared";
import type { ThemeId } from "@lumoralingo/shared/theme";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedValues } from "../../../theme/mobileTheme";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import {
  createNativeWordWiseGeometry,
  NativeWordWiseTips,
  nativeWordWiseTokenKey,
  type NativeWordWiseFlow,
} from "./NativeWordWiseTips";
import { buildNativeCjkFlexLayoutUnits } from "./cjkFlexLayout";
import {
  useCollocationUnderlineGeometry,
  NativeCollocationUnderlines,
} from "./NativeCollocationUnderlines";
import { NativeFirstLineIndent } from "./NativeFirstLineIndent";
import {
  getNativeSourceRowStyle,
  getNativeSourceTextStyle,
} from "./sourceTextLayout";
import { ReadingLexicalGestureContext } from "./ReadingLexicalGestureContext";
import {
  applyInlineSemanticsToNativeTokens,
  buildNativeInlineTextRuns,
} from "./inlineSemantics";
import type {
  NativeReadingBenchmarkEvent,
  NativeSentenceTokenSpan,
  NativeSentenceTokenVariant,
  ReadingTouchState,
} from "./types";

type NativeReadingTapBenchmarkEvent = Extract<
  NativeReadingBenchmarkEvent,
  { type: "tap" }
>;

export type NativeInteractiveLookupScope = "all" | "highlighted";

export interface NativeReviewTargetGeometry {
  sentenceIndex: number;
  target: ReadingReviewTarget;
  container: () => View | null;
  onMeasured: (
    rects: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> | null,
  ) => void;
  measure?: () => void;
}

interface NativeSentenceProps {
  reviewGeometry?: NativeReviewTargetGeometry;
  text: string;
  sentenceIndex: number;
  compactSpacing?: boolean;
  paragraphContinues?: boolean;
  /** Defined when these tokens flow directly in their source paragraph. */
  flowSeparator?: " " | "";
  flowRowRef?: React.RefObject<View | null>;
  wordWiseFlow?: NativeWordWiseFlow;
  reservedHintGap?: number;
  tokenScale?: number;
  firstLineIndentEm?: number;
  textAlign?: SourceTextAlign;
  rich?: boolean;
  renderMode?: NativeSentenceRenderMode;
  allowLookupInVisualRich?: boolean;
  resolveLookupText?: (payload: {
    fallbackLookupText: string;
    lookupVariant: NativeSentenceTokenVariant;
    sentence: string;
    sentenceIndex: number;
    wordIndex?: number;
    tokenIndex?: number;
    charStart?: number;
    charEnd?: number;
  }) => string | null | undefined;
  showHighlights?: boolean;
  /** An isolated practice sentence owns its highlights through props. */
  useReaderMarkerHighlights?: boolean;
  interactiveLookupScope?: NativeInteractiveLookupScope;
  emphasizedStudyWordSet?: Set<string>;
  emphasizedStudyPhraseSet?: Set<string>;
  lightweight?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  collocations?: Collocation[];
  inlineSpans?: ContentInlineSpan[];
  onSentenceLayout?: (
    sentenceIndex: number,
    localY: number,
    height?: number,
  ) => void;
  getScrollTouchState?: () => ReadingTouchState;
  onLookupTouchStart?: () => void;
  onBenchmarkEvent?: (event: NativeReadingBenchmarkEvent) => void;
  onWordPress?: (
    word: string,
    sentence: string,
    sentenceIndex: number,
    keyWord?: string,
  ) => void;
  onSentencePress?: (sentence: string, sentenceIndex: number) => void;
  reviewSelected?: boolean;
  onReviewSelect?: (
    sentence: string,
    sentenceIndex: number,
    reveal?: boolean,
  ) => void;
}

export type NativeSentenceRenderMode = "plain" | "visualRich" | "interactive";

const baseInteractiveTokenStyle = {
  paddingHorizontal: 2,
  borderBottomColor: "transparent",
  borderStyle: "solid" as const,
  borderRadius: 2,
  flexShrink: 0,
  maxWidth: "100%" as const,
};

const bareWordBoxStyle = {
  paddingHorizontal: 2,
  flexShrink: 0,
  maxWidth: "100%" as const,
};

const tokenBottomInset = 1.5;
const richTokenLineHeight = 22;
const proseLineHeight = 34;
const richTokenLineGap = proseLineHeight - richTokenLineHeight;
const reviewSelectionAlpha = 0.05;
const studyHighlightAlpha = 0.1;
const studyHighlightEmphasisAlpha = 0.28;

const blendRgb = (foreground: string, background: string, alpha: number) => {
  const underlay = background.split(",").map(Number);
  return foreground
    .split(",")
    .map((channel, i) =>
      Math.round(Number(channel) * alpha + underlay[i] * (1 - alpha)),
    )
    .join(", ");
};

const nativeSentenceThemeValuesByTheme = createThemedValues(({ colors }) => {
  const studyWordHighlightStyle = {
    backgroundColor: rgbaToken(
      colors.learning.wordHighlightBgRgb,
      studyHighlightAlpha,
    ),
    borderBottomColor: colors.learning.wordHighlightBorder,
    borderBottomWidth: 1.5,
    borderRadius: 4,
    borderStyle: "solid",
  };
  const studyPhraseHighlightStyle = {
    backgroundColor: rgbaToken(
      colors.learning.phraseHighlightBgRgb,
      studyHighlightAlpha,
    ),
    borderBottomColor: colors.learning.phraseHighlightBorder,
    borderBottomWidth: 1.5,
    borderRadius: 4,
    borderStyle: "solid",
  };
  // Android's adjacent Text boxes need a small overlap to avoid paint gaps.
  // Preblend against the reader's actual Review backdrops so that overlap
  // covers the seam without painting a second layer of translucent tint.
  const reviewPhraseFills = (backdrop: string) => {
    const fill = (alpha: number) =>
      rgbaToken(
        blendRgb(colors.learning.phraseHighlightBgRgb, backdrop, alpha),
        1,
      );
    return {
      normal: fill(studyHighlightAlpha),
      emphasized: fill(studyHighlightEmphasisAlpha),
    };
  };
  const sentenceTextStyle = {
    color: colors.text.primary,
    fontSize: 18,
    lineHeight: proseLineHeight,
    fontFamily: "Merriweather",
    writingDirection: "ltr" as const,
  };

  return {
    collocationBorderColor: colors.learning.collocationUnderline,
    androidReviewPhraseFills: {
      page: reviewPhraseFills(colors.surface.pageRgb),
      selected: reviewPhraseFills(
        blendRgb(
          colors.action.primaryBgRgb,
          colors.surface.pageRgb,
          reviewSelectionAlpha,
        ),
      ),
    },
    emphasizedStudyPhraseHighlightStyle: {
      ...studyPhraseHighlightStyle,
      backgroundColor: rgbaToken(
        colors.learning.phraseHighlightBgRgb,
        studyHighlightEmphasisAlpha,
      ),
    },
    emphasizedStudyWordHighlightStyle: {
      ...studyWordHighlightStyle,
      backgroundColor: rgbaToken(
        colors.learning.wordHighlightBgRgb,
        studyHighlightEmphasisAlpha,
      ),
    },
    inlineCodeBackgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.08),
    linkColor: colors.action.primaryBg,
    sentenceTextStyle,
    studyPhraseHighlightStyle,
    studyWordHighlightStyle,
    bareFlowTokenStyle: {
      ...sentenceTextStyle,
      lineHeight: richTokenLineHeight,
      marginBottom: richTokenLineGap,
      paddingBottom: tokenBottomInset,
    },
    tokenTextStyle: {
      ...sentenceTextStyle,
      borderBottomColor: "transparent",
      borderBottomWidth: tokenBottomInset,
      borderStyle: "solid" as const,
      lineHeight: richTokenLineHeight,
      marginBottom: richTokenLineGap,
    },
    vocabularyHighlightBackgroundColor: rgbaToken(
      colors.action.primaryBgRgb,
      0.05,
    ),
    vocabularyHighlightBorderColor: rgbaToken(colors.action.primaryBgRgb, 0.7),
  };
});

type SpaceMetrics = { width: number; ascent: number; descent: number };
const proseSpaceContext = React.createContext<SpaceMetrics | null>(null);

// Calibrate from the same native font, not a guessed fraction of an em. Keep
// the reader mounted on font-scale changes; regular Text is the fallback until
// the new space has reported both its Yoga width and Android line metrics.
export function AndroidProseSpaceProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  if (Platform.OS !== "android") return <>{children}</>;
  return <MeasuredProseSpaces>{children}</MeasuredProseSpaces>;
}

function MeasuredProseSpaces({ children }: { children: React.ReactNode }) {
  const { scale, fontScale } = useWindowDimensions();
  const { themeId } = useMobileTheme();
  const key = `${scale}:${fontScale}`;
  const [measurement, setMeasurement] = React.useState<
    (SpaceMetrics & { key: string }) | null
  >(null);
  const sample = React.useMemo(() => {
    let width = 0,
      ascent = 0,
      descent = 0;
    const publish = () => {
      if (width > 0 && ascent > 0 && descent >= 0)
        setMeasurement((old) =>
          old?.key === key &&
          old.width === width &&
          old.ascent === ascent &&
          old.descent === descent
            ? old
            : { key, width, ascent, descent },
        );
    };
    return {
      onLayout: (event: LayoutChangeEvent) => {
        width = event.nativeEvent.layout.width;
        publish();
      },
      onTextLayout: (event: TextLayoutEvent) => {
        const [line] = event.nativeEvent.lines;
        if (line?.text !== " ") return;
        ascent = line.ascender;
        descent = line.height - ascent + tokenBottomInset;
        publish();
      },
    };
  }, [key]);
  return (
    <proseSpaceContext.Provider
      value={measurement?.key === key ? measurement : null}
    >
      <Text
        {...disableCssInteropProps}
        key={key}
        {...sample}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={[
          nativeSentenceThemeValuesByTheme[themeId].bareFlowTokenStyle,
          { position: "absolute", top: 0, left: 0, opacity: 0 },
        ]}
      >
        {" "}
      </Text>
      {children}
    </proseSpaceContext.Provider>
  );
}

export const nativeReadingTokenRowStyle = {
  alignItems: "baseline" as const,
  direction: "ltr" as const,
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
};

const cjkNoBreakUnitStyle = {
  alignItems: "baseline" as const,
  direction: "ltr" as const,
  flexDirection: "row" as const,
  flexShrink: 0,
  maxWidth: "100%" as const,
};

export const NATIVE_PARAGRAPH_GAP = 18;
const sentenceContainerStyle = { marginBottom: NATIVE_PARAGRAPH_GAP };
const continuingParagraphSentenceContainerStyle = { marginBottom: 0 };
const hardBreakStyle = { height: 0, width: "100%" as const };
// This subtree only uses explicit React Native styles. NativeWind otherwise
// inserts a CssInterop component around every token-level Text/View, doubling
// the hottest fiber path during long-chapter mounts without adding styling.
const disableCssInteropProps = { cssInterop: false } as const;

export const getNativeInlineSemanticStyle = (
  semantics: string[] | undefined,
  themeId: ThemeId,
  scale = 1,
): Record<string, unknown> => {
  if (!semantics?.length) return {};
  const themeValues = nativeSentenceThemeValuesByTheme[themeId];
  const style: Record<string, unknown> = {};
  if (
    semantics.includes("superscript") ||
    semantics.includes("footnote_reference")
  ) {
    style.fontSize = 12 * scale;
    style.lineHeight = 18 * scale;
    style.transform = [{ translateY: -5 }];
  }
  if (semantics.includes("subscript")) {
    style.fontSize = 12 * scale;
    style.lineHeight = 18 * scale;
    style.transform = [{ translateY: 4 }];
  }
  if (semantics.includes("strong")) style.fontWeight = "700";
  if (semantics.includes("emphasis")) style.fontStyle = "italic";
  if (semantics.includes("code") || semantics.includes("math")) {
    style.fontFamily = "monospace";
    style.backgroundColor = themeValues.inlineCodeBackgroundColor;
  }
  const decorations: string[] = [];
  if (semantics.includes("underline")) decorations.push("underline");
  if (semantics.includes("strikethrough")) decorations.push("line-through");
  if (decorations.length) style.textDecorationLine = decorations.join(" ");
  if (semantics.includes("link")) style.color = themeValues.linkColor;
  if (semantics.includes("ruby_annotation")) {
    style.fontSize = 10 * scale;
    style.lineHeight = 14 * scale;
  }
  return style;
};
const compactSentenceContainerStyle = { marginBottom: 4 };
const tokenPressRetentionOffset = { top: 8, bottom: 8, left: 4, right: 4 };
const TOKEN_FALLBACK_MAX_DURATION_MS = 700;
// Keep this tighter than ScrollView's drag threshold: fast micro-drags may not
// emit scroll signals, but should not open lookup sheets as accidental taps.
const TOKEN_FALLBACK_CANCEL_MOVE_PX = 9;
const TOKEN_DUPLICATE_COMMIT_WINDOW_MS = 250;
const TOKEN_CANCELED_PRESS_SUPPRESSION_MS = 250;
const TOKEN_STALE_DRAG_SCROLL_GAP_MS = 160;
// RN dispatches onPressOut before onScrollBeginDrag/onScroll when a parent
// ScrollView claims the gesture, and those scroll signals can land several
// frames later when the JS thread is congested. Defer the fallback commit so
// a lagging scroll signal can still abort it; the normal onPress path commits
// immediately and cancels this timer, so taps are not slowed down.
const TOKEN_FALLBACK_COMMIT_DEFER_MS = 90;

const getNow = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

const WORD_TOKEN_PATTERN = "[\\p{L}\\p{N}]+(?:['’-][\\p{L}\\p{N}]+)*";
const WORD_TOKEN_REGEX = new RegExp(WORD_TOKEN_PATTERN, "gu");

type NativeSentenceMarkerHighlightEvent =
  | {
      kind: "add";
      lookupText: string;
      sourceSentenceIndex: number;
    }
  | {
      kind: "remove";
      lookupText: string;
    };

type PendingTokenPress = {
  spanKey: string;
  lookupText: string;
  wordIndex: number | null;
  tokenIndex: number | null;
  startedAt: number;
  pageX: number | null;
  pageY: number | null;
  maxMovePx: number;
};

type CanceledTokenPress = {
  spanKey: string;
  canceledAt: number;
};

type PendingFallbackCommit = {
  commit: () => void;
  spanKey: string;
  timerId: ReturnType<typeof setTimeout>;
  durationMs: number;
  movePx: number;
};

const getTokenPressMovePx = (
  pending: PendingTokenPress,
  event: GestureResponderEvent,
): number =>
  Math.hypot(
    typeof event.nativeEvent.pageX === "number" && pending.pageX !== null
      ? event.nativeEvent.pageX - pending.pageX
      : 0,
    typeof event.nativeEvent.pageY === "number" && pending.pageY !== null
      ? event.nativeEvent.pageY - pending.pageY
      : 0,
  );

const getDragState = (
  state: ReadingTouchState | null,
): "clear" | "active" | "stale" => {
  if (!state?.isDragging) {
    return "clear";
  }

  // A drag that just began may not have emitted its first scroll event yet;
  // sinceLastScrollEventMs would still point at the previous scroll session
  // and misclassify the fresh drag as "stale", letting the fallback commit
  // fire a lookup while the user is starting to scroll.
  if (
    typeof state.sinceDragStartMs === "number" &&
    Number.isFinite(state.sinceDragStartMs) &&
    state.sinceDragStartMs < TOKEN_STALE_DRAG_SCROLL_GAP_MS
  ) {
    return "active";
  }

  if (
    !state.isMomentum &&
    typeof state.sinceLastScrollEventMs === "number" &&
    Number.isFinite(state.sinceLastScrollEventMs) &&
    state.sinceLastScrollEventMs >= TOKEN_STALE_DRAG_SCROLL_GAP_MS
  ) {
    return "stale";
  }

  return "active";
};

const hasScrollGestureSignalSince = (
  state: ReadingTouchState | null,
  startedAt: number,
  now: number,
): boolean => {
  const happenedSince = (elapsedMs: number | null | undefined) =>
    typeof elapsedMs === "number" &&
    Number.isFinite(elapsedMs) &&
    now - Math.max(0, elapsedMs) >= startedAt;

  return (
    happenedSince(state?.sinceLastScrollEventMs) ||
    (Boolean(state?.isDragging) && happenedSince(state?.sinceDragStartMs))
  );
};

const markerHighlightListeners = new Set<
  (event: NativeSentenceMarkerHighlightEvent) => void
>();

const normalizeMarkerLookupText = (value: string): string =>
  value.replace(/[’]/g, "'").toLowerCase().trim().replace(/\s+/g, " ");

const tokenizeMarkerText = (value: string): string[] =>
  (value.replace(/[’]/g, "'").toLowerCase().match(WORD_TOKEN_REGEX) || []).map(
    (token) => normalizeMarkerLookupText(token),
  );

const hasContiguousTokenMatch = (
  sentenceTokens: string[],
  lookupTokens: string[],
): boolean => {
  if (!sentenceTokens.length || !lookupTokens.length) return false;
  if (lookupTokens.length > sentenceTokens.length) return false;

  for (
    let index = 0;
    index <= sentenceTokens.length - lookupTokens.length;
    index += 1
  ) {
    let matched = true;
    for (let inner = 0; inner < lookupTokens.length; inner += 1) {
      if (sentenceTokens[index + inner] !== lookupTokens[inner]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }

  return false;
};

const sentenceContainsMarkerLookup = (
  sentence: string,
  lookupText: string,
): boolean => {
  const normalizedLookup = normalizeMarkerLookupText(lookupText);
  if (!normalizedLookup) return false;

  const sentenceTokens = tokenizeMarkerText(sentence);
  const lookupTokens = tokenizeMarkerText(normalizedLookup);
  if (lookupTokens.length === 1) {
    return sentenceTokens.includes(lookupTokens[0]);
  }

  return hasContiguousTokenMatch(sentenceTokens, lookupTokens);
};

const emitMarkerHighlight = (event: NativeSentenceMarkerHighlightEvent) => {
  markerHighlightListeners.forEach((listener) => listener(event));
};

const scheduleMarkerHighlightBroadcast = (
  event: NativeSentenceMarkerHighlightEvent,
) => {
  const run = () => emitMarkerHighlight(event);
  const runAfterInteractions = InteractionManager?.runAfterInteractions;
  if (typeof runAfterInteractions === "function") {
    runAfterInteractions(() => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(run);
        return;
      }
      setTimeout(run, 0);
    });
    return;
  }

  setTimeout(run, 0);
};

export const broadcastReadingMarkerHighlightRemoval = (
  lookupText: string,
  wordWise?: ReadingWordWiseController,
) => {
  if (!lookupText) return;
  // Clear the captured chapter owner synchronously; a deferred global token
  // broadcast must not clear a newer chapter/account's manually revealed hints.
  wordWise?.dismiss(lookupText);
  scheduleMarkerHighlightBroadcast({ kind: "remove", lookupText });
};

const isVisibleLookupHighlightVariant = (
  variant: NativeSentenceTokenVariant,
): boolean =>
  variant === "study-word" ||
  variant === "study-phrase" ||
  variant === "wordbook-phrase" ||
  variant === "vocab" ||
  variant === "collocation";

export const getNativeSentenceTokenStyle = (
  variant: NativeSentenceTokenVariant,
  themeId: ThemeId,
  emphasizeStudyHighlight = false,
  androidReviewBackdrop?: "page" | "selected",
): Record<string, unknown> => {
  const themeValues = nativeSentenceThemeValuesByTheme[themeId];
  switch (variant) {
    case "study-word":
      return {
        ...baseInteractiveTokenStyle,
        ...(emphasizeStudyHighlight
          ? themeValues.emphasizedStudyWordHighlightStyle
          : themeValues.studyWordHighlightStyle),
      };
    case "study-phrase": {
      const style = emphasizeStudyHighlight
        ? themeValues.emphasizedStudyPhraseHighlightStyle
        : themeValues.studyPhraseHighlightStyle;
      const reviewFills = androidReviewBackdrop
        ? themeValues.androidReviewPhraseFills[androidReviewBackdrop]
        : undefined;
      return {
        ...baseInteractiveTokenStyle,
        ...style,
        backgroundColor: reviewFills
          ? reviewFills[emphasizeStudyHighlight ? "emphasized" : "normal"]
          : style.backgroundColor,
      };
    }
    case "wordbook-phrase":
      return {
        ...baseInteractiveTokenStyle,
        backgroundColor: themeValues.vocabularyHighlightBackgroundColor,
        borderBottomColor: themeValues.vocabularyHighlightBorderColor,
        borderBottomWidth: 1.5,
        borderStyle: "dotted",
      };
    case "vocab":
      return {
        ...baseInteractiveTokenStyle,
        backgroundColor: themeValues.vocabularyHighlightBackgroundColor,
        borderBottomColor: themeValues.vocabularyHighlightBorderColor,
        borderBottomWidth: 1.5,
        borderStyle: "dotted",
      };
    case "collocation":
      return {
        ...baseInteractiveTokenStyle,
        borderBottomColor: themeValues.collocationBorderColor,
        borderBottomWidth: 1.5,
        borderStyle: "solid",
      };
    case "word":
      return baseInteractiveTokenStyle;
    case "plain":
    default:
      return {};
  }
};

const containsNormalizedPhrase = (
  container: string,
  target: string,
): boolean => {
  const containerTokens = container.split(" ").filter(Boolean);
  const targetTokens = target.split(" ").filter(Boolean);
  if (
    targetTokens.length === 0 ||
    targetTokens.length > containerTokens.length
  ) {
    return false;
  }

  for (
    let startIndex = 0;
    startIndex <= containerTokens.length - targetTokens.length;
    startIndex += 1
  ) {
    if (
      targetTokens.every(
        (token, offset) => containerTokens[startIndex + offset] === token,
      )
    ) {
      return true;
    }
  }
  return false;
};

export const isNativeSentenceStudyHighlightEmphasized = (
  span: NativeSentenceTokenSpan,
  emphasizedStudyWordSet?: Set<string>,
  emphasizedStudyPhraseSet?: Set<string>,
): boolean => {
  const normalizedLookup = normalizeReadingLookupText(
    span.lookupText || span.text,
  );
  if (!normalizedLookup) return false;

  if (span.variant === "study-word") {
    return Boolean(emphasizedStudyWordSet?.has(normalizedLookup));
  }
  if (span.variant !== "study-phrase") return false;

  return Array.from(emphasizedStudyPhraseSet || []).some((target) => {
    const normalizedTarget = normalizeReadingLookupText(target);
    return (
      normalizedTarget === normalizedLookup ||
      containsNormalizedPhrase(normalizedLookup, normalizedTarget)
    );
  });
};

export const getNativeSentenceTokenJoinStyle = (
  span: NativeSentenceTokenSpan,
): Record<string, unknown> => {
  const isJoinedVariant =
    span.variant === "collocation" || span.variant === "study-phrase";
  const joinsFromPrevious =
    Boolean(span.layoutContinuesFromPrevious) ||
    (isJoinedVariant && Boolean(span.continuesFromPrevious));
  const joinsToNext =
    Boolean(span.layoutContinuesToNext) ||
    (isJoinedVariant && Boolean(span.continuesToNext));
  if (!joinsFromPrevious && !joinsToNext && !isJoinedVariant) {
    return {};
  }

  const style: Record<string, unknown> = {};

  if (joinsFromPrevious) {
    style.marginLeft = -1;
    style.borderTopLeftRadius = 0;
    style.borderBottomLeftRadius = 0;
  }

  if (joinsToNext) {
    style.borderTopRightRadius = 0;
    style.borderBottomRightRadius = 0;
  }

  if (span.layoutContinuesFromPrevious || span.layoutContinuesToNext) {
    style.paddingLeft = span.layoutContinuesFromPrevious ? 0 : 2;
    style.paddingRight = span.layoutContinuesToNext ? 0 : 2;
  }

  if (!/\S/.test(span.text)) {
    style.paddingHorizontal = 0;
  }

  return style;
};

export const NativeSentence = React.memo(function NativeSentence({
  text,
  sentenceIndex,
  compactSpacing = false,
  paragraphContinues = false,
  flowSeparator,
  flowRowRef,
  wordWiseFlow,
  reservedHintGap,
  tokenScale,
  firstLineIndentEm,
  textAlign,
  showHighlights = true,
  useReaderMarkerHighlights = true,
  interactiveLookupScope = "all",
  emphasizedStudyWordSet,
  emphasizedStudyPhraseSet,
  lightweight = false,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
  knownWords,
  collocations,
  inlineSpans,
  resolveLookupText,
  getScrollTouchState,
  onLookupTouchStart,
  onBenchmarkEvent,
  onSentenceLayout,
  onWordPress,
  onSentencePress,
  reviewSelected = false,
  onReviewSelect,
  reviewGeometry,
}: NativeSentenceProps) {
  const { themeId, colors } = useMobileTheme();
  const { t } = useI18n();
  const selectionGesture = React.useRef({
    x: 0,
    y: 0,
    canceled: false,
    started: 0,
  });
  const wordWise = React.useContext(ReadingWordWiseContext);
  const readingGestures = React.useContext(ReadingLexicalGestureContext);
  const markKnown = readingGestures?.markKnown;
  const gesturesEnabled = Boolean(readingGestures);
  const lexicalGesture = React.useMemo(
    () => createReadingLexicalGesture(),
    // A sentence's pending gesture must not survive recycling or mode changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, sentenceIndex, gesturesEnabled],
  );
  React.useEffect(() => () => lexicalGesture.cancel(), [lexicalGesture]);
  const pressSequenceRef = React.useRef(0);
  const longPressedTokenRef = React.useRef<string | null>(null);
  const wordWiseGeometry = React.useMemo(createNativeWordWiseGeometry, [
    text,
    sentenceIndex,
  ]);
  const [wordWiseGap, setWordWiseGap] = React.useState(0);
  const themeValues = nativeSentenceThemeValuesByTheme[themeId];
  const [localStudyWordSet, setLocalStudyWordSet] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [localStudyPhraseSet, setLocalStudyPhraseSet] = React.useState<
    Set<string>
  >(() => new Set());
  const pendingTokenPressRef = React.useRef<PendingTokenPress | null>(null);
  const canceledTokenPressRef = React.useRef<CanceledTokenPress | null>(null);
  const pendingFallbackCommitRef = React.useRef<PendingFallbackCommit | null>(
    null,
  );
  const lastTokenCommitRef = React.useRef<{
    spanKey: string;
    committedAt: number;
    pressSequence: number;
  } | null>(null);
  const reviewTokenTreeStateRef = React.useRef({
    text,
    sentenceIndex,
    hydrated: false,
  });
  if (
    reviewTokenTreeStateRef.current.text !== text ||
    reviewTokenTreeStateRef.current.sentenceIndex !== sentenceIndex
  ) {
    reviewTokenTreeStateRef.current = {
      text,
      sentenceIndex,
      hydrated: false,
    };
  }

  const cancelPendingFallbackCommit = React.useCallback(() => {
    const pending = pendingFallbackCommitRef.current;
    if (!pending) {
      return;
    }
    clearTimeout(pending.timerId);
    pendingFallbackCommitRef.current = null;
  }, []);

  React.useEffect(
    () => () => {
      cancelPendingFallbackCommit();
    },
    [cancelPendingFallbackCommit],
  );

  const addLocalMarkerHighlight = React.useCallback((lookupText: string) => {
    const normalizedLookupText = normalizeMarkerLookupText(lookupText);
    if (!normalizedLookupText) {
      return;
    }

    if (normalizedLookupText.includes(" ")) {
      setLocalStudyPhraseSet((prev) => {
        if (prev.has(normalizedLookupText)) return prev;
        const next = new Set(prev);
        next.add(normalizedLookupText);
        return next;
      });
      return;
    }

    setLocalStudyWordSet((prev) => {
      if (prev.has(normalizedLookupText)) return prev;
      const next = new Set(prev);
      next.add(normalizedLookupText);
      return next;
    });
  }, []);

  const removeLocalMarkerHighlight = React.useCallback((lookupText: string) => {
    const normalizedLookupText = normalizeMarkerLookupText(lookupText);
    if (!normalizedLookupText) {
      return;
    }

    if (normalizedLookupText.includes(" ")) {
      setLocalStudyPhraseSet((prev) => {
        if (!prev.has(normalizedLookupText)) return prev;
        const next = new Set(prev);
        next.delete(normalizedLookupText);
        return next;
      });
      return;
    }

    setLocalStudyWordSet((prev) => {
      if (!prev.has(normalizedLookupText)) return prev;
      const next = new Set(prev);
      next.delete(normalizedLookupText);
      return next;
    });
  }, []);

  React.useEffect(() => {
    setLocalStudyWordSet((prev) => (prev.size === 0 ? prev : new Set()));
    setLocalStudyPhraseSet((prev) => (prev.size === 0 ? prev : new Set()));
  }, [sentenceIndex, text]);

  React.useEffect(() => {
    if (lightweight || !useReaderMarkerHighlights) {
      return undefined;
    }

    const listener = (event: NativeSentenceMarkerHighlightEvent) => {
      if (event.kind === "remove") {
        removeLocalMarkerHighlight(event.lookupText);
        return;
      }
      if (event.sourceSentenceIndex === sentenceIndex) {
        return;
      }
      if (!sentenceContainsMarkerLookup(text, event.lookupText)) {
        return;
      }
      addLocalMarkerHighlight(event.lookupText);
    };

    markerHighlightListeners.add(listener);
    return () => {
      markerHighlightListeners.delete(listener);
    };
  }, [
    addLocalMarkerHighlight,
    lightweight,
    removeLocalMarkerHighlight,
    sentenceIndex,
    text,
    useReaderMarkerHighlights,
  ]);

  // The measured source span may include inert punctuation. Lookup/help must
  // still carry the admitted target's logical query, not a new surface key.
  const activeReviewText = reviewGeometry?.target.range
    ? normalizeReadingLookupText(reviewGeometry.target.text)
    : null;
  const activeReviewWord =
    reviewGeometry?.target.kind === "word" ? activeReviewText : null;
  const activeReviewPhrase =
    reviewGeometry?.target.kind === "phrase" ? activeReviewText : null;
  const effectiveStudyWordSet = React.useMemo(() => {
    if (localStudyWordSet.size === 0 && !activeReviewWord) {
      return studyWordSet;
    }
    const next = new Set(studyWordSet || []);
    localStudyWordSet.forEach((word) => next.add(word));
    if (activeReviewWord) next.add(activeReviewWord);
    return next;
  }, [localStudyWordSet, studyWordSet, activeReviewWord]);

  const effectiveStudyPhraseSet = React.useMemo(() => {
    if (localStudyPhraseSet.size === 0 && !activeReviewPhrase) {
      return studyPhraseSet;
    }
    const next = new Set(studyPhraseSet || []);
    localStudyPhraseSet.forEach((phrase) => next.add(phrase));
    if (activeReviewPhrase) next.add(activeReviewPhrase);
    return next;
  }, [localStudyPhraseSet, studyPhraseSet, activeReviewPhrase]);

  const emitTapBenchmarkEvent = React.useCallback(
    (
      phase: NativeReadingTapBenchmarkEvent["phase"],
      span: NativeSentenceTokenSpan,
      details: {
        durationMs?: number | null;
        movePx?: number | null;
        cancelReason?: NativeReadingTapBenchmarkEvent["cancelReason"];
      } = {},
    ) => {
      if (!onBenchmarkEvent) {
        return;
      }

      const state = getScrollTouchState?.() || null;
      onBenchmarkEvent({
        type: "tap",
        phase,
        sentenceIndex,
        lookupText: span.lookupText || "",
        wordIndex:
          typeof span.wordIndex === "number" && Number.isFinite(span.wordIndex)
            ? span.wordIndex
            : null,
        tokenIndex:
          typeof span.tokenIndex === "number" &&
          Number.isFinite(span.tokenIndex)
            ? span.tokenIndex
            : null,
        durationMs: details.durationMs ?? null,
        movePx: details.movePx ?? null,
        dragState: getDragState(state),
        isScrollActive: state?.isScrollActive ?? null,
        isDragging: state?.isDragging ?? null,
        isMomentum: state?.isMomentum ?? null,
        sinceScrollEndMs: state?.sinceScrollEndMs ?? null,
        sinceMomentumEndMs: state?.sinceMomentumEndMs ?? null,
        sinceLastScrollEventMs: state?.sinceLastScrollEventMs ?? null,
        eventTimeMs: getNow(),
        ...(details.cancelReason ? { cancelReason: details.cancelReason } : {}),
      });
    },
    [getScrollTouchState, onBenchmarkEvent, sentenceIndex],
  );

  const handleLookupPress = React.useCallback(
    (
      span: NativeSentenceTokenSpan,
      activation: "tap" | "long-press" = "tap",
    ) => {
      const fallbackLookupText = resolveReadingLookupText(
        span.text,
        span.lookupText,
      );
      if (!fallbackLookupText) {
        return;
      }

      const resolvedLookupText = resolveLookupText?.({
        fallbackLookupText,
        lookupVariant: span.variant,
        sentence: text,
        sentenceIndex,
        wordIndex: span.wordIndex,
        tokenIndex: span.tokenIndex,
        charStart: span.charStart,
        charEnd: span.charEnd,
      });
      let lookupText = fallbackLookupText;
      if (resolvedLookupText && isReadingLookupEligible(resolvedLookupText)) {
        lookupText = normalizeReadingLookupText(resolvedLookupText);
      }

      // Highlight/mastery keys remain normalized. Dictionary lookup gets the
      // actual occurrence's surface (including case/apostrophes), not that key.
      const queryPattern = new RegExp(
        lookupText
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace(/'/g, "['’]")
          .replace(/ /g, "\\s+"),
        "giu",
      );
      const surface = Array.from(text.matchAll(queryPattern)).find(
        (match) =>
          typeof span.charStart === "number" &&
          typeof span.charEnd === "number" &&
          match.index <= span.charStart &&
          match.index + match[0].length >= span.charEnd &&
          normalizeReadingLookupText(match[0]) === lookupText,
      )?.[0];
      const dictionaryQuery =
        surface?.trim().replace(/\s+/g, " ") || lookupText;

      const activationTime = getNow();
      // A memoized sentence can survive a Review target change during the
      // double-tap window. Don't open help or retire a different selection.
      const reviewKey = readingGestures?.getReviewKey?.();
      const isStillTap = () =>
        reviewKey === readingGestures?.getReviewKey?.() &&
        !hasScrollGestureSignalSince(
          getScrollTouchState?.() || null,
          activationTime,
          getNow(),
        );
      const single = () => {
        if (!isStillTap()) return;
        if (useReaderMarkerHighlights && !readingGestures?.getReviewKey) {
          addLocalMarkerHighlight(lookupText);
          scheduleMarkerHighlightBroadcast({
            kind: "add",
            lookupText,
            sourceSentenceIndex: sentenceIndex,
          });
        }
        const handlerStartedAt = getNow();
        const touchState = getScrollTouchState?.() || null;
        onBenchmarkEvent?.({
          type: "lookup-handler-start",
          sentenceIndex,
          lookupText,
          handlerDurationMs: null,
          isScrollActive: touchState?.isScrollActive ?? null,
          isDragging: touchState?.isDragging ?? null,
          isMomentum: touchState?.isMomentum ?? null,
          sinceScrollEndMs: touchState?.sinceScrollEndMs ?? null,
          sinceMomentumEndMs: touchState?.sinceMomentumEndMs ?? null,
          sinceLastScrollEventMs: touchState?.sinceLastScrollEventMs ?? null,
          eventTimeMs: handlerStartedAt,
        });
        const handler =
          activation === "long-press" ? readingGestures?.lookup : onWordPress;
        handler?.(dictionaryQuery, text, sentenceIndex, span.keyWord);
        const handlerEndedAt = getNow();
        onBenchmarkEvent?.({
          type: "lookup-handler-end",
          sentenceIndex,
          lookupText,
          handlerDurationMs: handlerEndedAt - handlerStartedAt,
          isScrollActive: touchState?.isScrollActive ?? null,
          isDragging: touchState?.isDragging ?? null,
          isMomentum: touchState?.isMomentum ?? null,
          sinceScrollEndMs: touchState?.sinceScrollEndMs ?? null,
          sinceMomentumEndMs: touchState?.sinceMomentumEndMs ?? null,
          sinceLastScrollEventMs: touchState?.sinceLastScrollEventMs ?? null,
          eventTimeMs: handlerEndedAt,
        });
      };
      if (activation === "long-press" || !markKnown) {
        single();
        return;
      }
      // Detected-only collocations are lookup targets, not saved highlights.
      const highlighted =
        span.variant === "vocab" ||
        span.variant === "study-word" ||
        span.variant === "study-phrase" ||
        span.variant === "wordbook-phrase";
      lexicalGesture.activate({
        key: `${reviewKey ?? ""}:${sentenceIndex}:${span.lookupGroupStart ?? span.charStart}:${lookupText}`,
        highlighted,
        single,
        markKnown: () => {
          if (isStillTap()) markKnown(lookupText);
        },
      });
    },
    [
      addLocalMarkerHighlight,
      lexicalGesture,
      markKnown,
      getScrollTouchState,
      onBenchmarkEvent,
      onWordPress,
      readingGestures,
      resolveLookupText,
      sentenceIndex,
      text,
      useReaderMarkerHighlights,
    ],
  );

  const commitLookupOnce = React.useCallback(
    (span: NativeSentenceTokenSpan) => {
      const now = getNow();
      const lastCommit = lastTokenCommitRef.current;
      if (
        lastCommit?.spanKey === span.key &&
        (!gesturesEnabled ||
          lastCommit.pressSequence === pressSequenceRef.current) &&
        now - lastCommit.committedAt < TOKEN_DUPLICATE_COMMIT_WINDOW_MS
      ) {
        emitTapBenchmarkEvent("duplicate-suppressed", span);
        return;
      }

      lastTokenCommitRef.current = {
        spanKey: span.key,
        committedAt: now,
        pressSequence: pressSequenceRef.current,
      };
      canceledTokenPressRef.current = null;
      pendingTokenPressRef.current = null;
      cancelPendingFallbackCommit();
      emitTapBenchmarkEvent("commit", span);
      handleLookupPress(span);
    },
    [
      cancelPendingFallbackCommit,
      emitTapBenchmarkEvent,
      gesturesEnabled,
      handleLookupPress,
    ],
  );

  const shouldSuppressCanceledTokenPress = React.useCallback(
    (span: NativeSentenceTokenSpan) => {
      const canceled = canceledTokenPressRef.current;
      if (!canceled || canceled.spanKey !== span.key) {
        return false;
      }

      if (
        getNow() - canceled.canceledAt <=
        TOKEN_CANCELED_PRESS_SUPPRESSION_MS
      ) {
        return true;
      }

      canceledTokenPressRef.current = null;
      return false;
    },
    [],
  );

  const handleTokenLongPress = React.useCallback(
    (span: NativeSentenceTokenSpan, event: GestureResponderEvent) => {
      event.stopPropagation?.();
      const pending = pendingTokenPressRef.current;
      const now = getNow();
      const state = getScrollTouchState?.() || null;
      if (
        !readingGestures?.lookup ||
        pending?.spanKey !== span.key ||
        Math.max(pending.maxMovePx, getTokenPressMovePx(pending, event)) >=
          TOKEN_FALLBACK_CANCEL_MOVE_PX ||
        getDragState(state) === "active" ||
        hasScrollGestureSignalSince(state, pending.startedAt, now)
      )
        return;
      lexicalGesture.cancel();
      cancelPendingFallbackCommit();
      pendingTokenPressRef.current = null;
      // Keep consumption until the next physical press, not a short timestamp
      // window: users may keep holding well after long-press lookup opens.
      longPressedTokenRef.current = span.key;
      handleLookupPress(span, "long-press");
    },
    [
      cancelPendingFallbackCommit,
      getScrollTouchState,
      handleLookupPress,
      lexicalGesture,
      readingGestures,
    ],
  );

  const handleTokenPressIn = React.useCallback(
    (span: NativeSentenceTokenSpan, event: GestureResponderEvent) => {
      event.stopPropagation?.();
      longPressedTokenRef.current = null;
      onLookupTouchStart?.();
      // A second physical tap may start before the scroll-safe fallback fires.
      // Settle that first completed tap before assigning the next press identity.
      if (gesturesEnabled && pendingFallbackCommitRef.current) {
        const previous = pendingFallbackCommitRef.current;
        clearTimeout(previous.timerId);
        previous.commit();
      }
      pressSequenceRef.current += 1;
      canceledTokenPressRef.current = null;
      cancelPendingFallbackCommit();
      pendingTokenPressRef.current = {
        spanKey: span.key,
        lookupText: span.lookupText || "",
        wordIndex:
          typeof span.wordIndex === "number" && Number.isFinite(span.wordIndex)
            ? span.wordIndex
            : null,
        tokenIndex:
          typeof span.tokenIndex === "number" &&
          Number.isFinite(span.tokenIndex)
            ? span.tokenIndex
            : null,
        startedAt: getNow(),
        pageX:
          typeof event.nativeEvent.pageX === "number"
            ? event.nativeEvent.pageX
            : null,
        pageY:
          typeof event.nativeEvent.pageY === "number"
            ? event.nativeEvent.pageY
            : null,
        maxMovePx: 0,
      };
      emitTapBenchmarkEvent("press-in", span);
    },
    [
      cancelPendingFallbackCommit,
      emitTapBenchmarkEvent,
      gesturesEnabled,
      onLookupTouchStart,
    ],
  );

  // Raw touch events still track movement when scrolling takes over, so a drag
  // returning to its starting point cannot accidentally open a lookup.
  const handleTokenTouchMove = React.useCallback(
    (event: GestureResponderEvent) => {
      const pending = pendingTokenPressRef.current;
      if (!pending) return;
      pending.maxMovePx = Math.max(
        pending.maxMovePx,
        getTokenPressMovePx(pending, event),
      );
    },
    [],
  );

  const handleTokenTouchCancel = React.useCallback(() => {
    const pending = pendingTokenPressRef.current;
    if (pending) {
      canceledTokenPressRef.current = {
        spanKey: pending.spanKey,
        canceledAt: getNow(),
      };
      pendingTokenPressRef.current = null;
    }
    cancelPendingFallbackCommit();
  }, [cancelPendingFallbackCommit]);

  const handleTokenPressOut = React.useCallback(
    (span: NativeSentenceTokenSpan, event: GestureResponderEvent) => {
      event.stopPropagation?.();
      const pending = pendingTokenPressRef.current;
      if (!pending || pending.spanKey !== span.key) {
        if (pending) {
          canceledTokenPressRef.current = {
            spanKey: span.key,
            canceledAt: getNow(),
          };
          pendingTokenPressRef.current = null;
          emitTapBenchmarkEvent("press-out-cancel", span, {
            cancelReason: "different-token",
          });
        }
        return;
      }

      const now = getNow();
      const durationMs = now - pending.startedAt;
      const movePx = Math.max(
        pending.maxMovePx,
        getTokenPressMovePx(pending, event),
      );
      const state = getScrollTouchState?.() || null;
      const dragState = getDragState(state);
      // Do not use the age of the latest scroll event as proof that a drag is
      // over. A long render can delay press-out until that event looks stale,
      // even though the drag began after this token press.
      const scrollGestureSignalSincePress = hasScrollGestureSignalSince(
        state,
        pending.startedAt,
        now,
      );
      const shouldCommitFallback =
        durationMs <= TOKEN_FALLBACK_MAX_DURATION_MS &&
        movePx < TOKEN_FALLBACK_CANCEL_MOVE_PX &&
        dragState !== "active" &&
        !scrollGestureSignalSincePress;

      const cancelReason =
        durationMs > TOKEN_FALLBACK_MAX_DURATION_MS
          ? "duration"
          : movePx >= TOKEN_FALLBACK_CANCEL_MOVE_PX
            ? "moved"
            : dragState === "active" || scrollGestureSignalSincePress
              ? "dragging"
              : undefined;

      emitTapBenchmarkEvent(
        shouldCommitFallback ? "press-out-commit" : "press-out-cancel",
        span,
        { durationMs, movePx, cancelReason },
      );

      if (shouldCommitFallback) {
        // Defer the commit so that a lagging onScrollBeginDrag/onScroll
        // signal (RN dispatches them a frame after onPressOut when scroll
        // claims the gesture) can still abort the commit.
        cancelPendingFallbackCommit();
        const spanForTimer = span;
        const commit = () => {
          pendingFallbackCommitRef.current = null;
          const latestState = getScrollTouchState?.() || null;
          const latestDragState = getDragState(latestState);
          const latestNow = getNow();
          const scrollSignalArrivedDuringDefer =
            typeof latestState?.sinceLastScrollEventMs === "number" &&
            Number.isFinite(latestState.sinceLastScrollEventMs) &&
            latestState.sinceLastScrollEventMs <=
              TOKEN_FALLBACK_COMMIT_DEFER_MS;
          const scrollGestureSignalSincePress = hasScrollGestureSignalSince(
            latestState,
            pending.startedAt,
            latestNow,
          );

          if (
            latestDragState === "active" ||
            latestState?.isMomentum ||
            scrollSignalArrivedDuringDefer ||
            scrollGestureSignalSincePress
          ) {
            canceledTokenPressRef.current = {
              spanKey: spanForTimer.key,
              canceledAt: getNow(),
            };
            pendingTokenPressRef.current = null;
            emitTapBenchmarkEvent("press-out-cancel", spanForTimer, {
              durationMs,
              movePx,
              cancelReason: "dragging",
            });
            return;
          }

          commitLookupOnce(spanForTimer);
        };
        const timerId = setTimeout(commit, TOKEN_FALLBACK_COMMIT_DEFER_MS);
        pendingFallbackCommitRef.current = {
          commit,
          spanKey: span.key,
          timerId,
          durationMs,
          movePx,
        };
      } else {
        canceledTokenPressRef.current = {
          spanKey: span.key,
          canceledAt: now,
        };
        pendingTokenPressRef.current = null;
      }
    },
    [
      cancelPendingFallbackCommit,
      commitLookupOnce,
      emitTapBenchmarkEvent,
      getScrollTouchState,
    ],
  );

  const lightweightRuns = React.useMemo(
    () =>
      buildNativeInlineTextRuns(text, inlineSpans, `sentence:${sentenceIndex}`),
    [inlineSpans, sentenceIndex, text],
  );
  // Nested Text is virtual on native: its transform does not shift the glyph
  // baseline. Script runs need the existing layout-backed token Text hosts,
  // including unhighlighted Review and lightweight rendering. Keep authored
  // characters and the normal lookup-eligibility policy unchanged.
  const requiresScriptTextHosts = lightweightRuns.some((run) =>
    run.inlineSemantics.some(
      (kind) =>
        kind === "superscript" ||
        kind === "subscript" ||
        kind === "footnote_reference",
    ),
  );
  const hadHydratedReviewTokenTree =
    interactiveLookupScope === "highlighted" &&
    reviewTokenTreeStateRef.current.hydrated;
  // First-line layout requires a real leading attachment in the token row;
  // do not substitute spaces or indent every wrapped line/sentence.
  const requiresFirstLineLayout = (firstLineIndentEm ?? 0) > 0;
  const requiresReviewTextHosts = Boolean(reviewGeometry?.target.range);
  const shouldBuildTokenSpans =
    requiresReviewTextHosts ||
    !lightweight ||
    hadHydratedReviewTokenTree ||
    requiresScriptTextHosts ||
    requiresFirstLineLayout;
  const spans = React.useMemo(
    () =>
      shouldBuildTokenSpans
        ? applyInlineSemanticsToNativeTokens(
            buildNativeSentenceTokenSpans({
              text,
              showHighlights,
              highlightSet,
              studyWordSet: effectiveStudyWordSet,
              studyPhraseSet: effectiveStudyPhraseSet,
              wordbookPhraseSet,
              knownWords,
              collocations,
              preserveWordBoundaries: true,
            }),
            inlineSpans,
          )
        : [],
    [
      collocations,
      effectiveStudyPhraseSet,
      effectiveStudyWordSet,
      highlightSet,
      inlineSpans,
      knownWords,
      shouldBuildTokenSpans,
      showHighlights,
      text,
      wordbookPhraseSet,
    ],
  );

  // Article Review only exposes visible reinforcement highlights to lookup.
  // Sentences without one do not need the expensive word/space/punctuation
  // host tree; reuse the proven lightweight inline renderer until a target or
  // filtered collocation becomes visible. Once hydrated, keep the stable
  // per-token flex renderer even during a paragraph-level lightweight pass so
  // phrase wrapping and FlatList geometry cannot oscillate between layouts.
  const hasVisibleLookupHighlight = spans.some((span) =>
    isVisibleLookupHighlightVariant(span.variant),
  );
  if (
    !lightweight &&
    interactiveLookupScope === "highlighted" &&
    hasVisibleLookupHighlight
  ) {
    // Script-only host materialization is not interactive Review hydration.
    reviewTokenTreeStateRef.current.hydrated = true;
  }
  const preserveHydratedReviewTokenTree =
    interactiveLookupScope === "highlighted" &&
    reviewTokenTreeStateRef.current.hydrated;
  const useLookupScopedPlainText =
    interactiveLookupScope === "highlighted" &&
    !preserveHydratedReviewTokenTree &&
    !requiresReviewTextHosts &&
    !requiresScriptTextHosts &&
    !requiresFirstLineLayout;
  const useLightweightPlainText =
    lightweight &&
    !requiresReviewTextHosts &&
    !preserveHydratedReviewTokenTree &&
    !requiresScriptTextHosts &&
    !requiresFirstLineLayout;

  const layoutUnits = React.useMemo(
    () =>
      useLookupScopedPlainText ? [] : buildNativeCjkFlexLayoutUnits(spans),
    [spans, useLookupScopedPlainText],
  );

  const underlineGeometry = useCollocationUnderlineGeometry(layoutUnits);
  const stackedRowRef = React.useRef<View>(null);
  const setStackedRow = React.useCallback(
    (row: View | null) => {
      stackedRowRef.current = row;
      wordWiseGeometry.row = row;
    },
    [wordWiseGeometry],
  );
  const reviewTokens = React.useRef(new Map<string, Text>());
  const reviewMeasurementOwner = React.useRef(reviewGeometry);
  reviewMeasurementOwner.current = reviewGeometry;
  const reviewMeasurementSequence = React.useRef(0);
  const reviewSpans = React.useMemo(() => {
    const range = reviewGeometry?.target.range;
    if (!range || reviewGeometry?.target.sentenceText !== text) return [];
    const selected = spans.filter(
      (span) =>
        span.charStart != null &&
        span.charEnd != null &&
        span.charStart < range.end &&
        span.charEnd > range.start,
    );
    if (
      selected[0]?.charStart !== range.start ||
      selected.at(-1)?.charEnd !== range.end
    )
      return [];
    return selected.filter((span) => !span.hardBreak && /\S/.test(span.text));
  }, [reviewGeometry, spans, text]);
  const reviewSpanKeys = React.useMemo(
    () => new Set(reviewSpans.map((span) => span.key)),
    [reviewSpans],
  );
  const measureReviewTarget = React.useCallback(() => {
    if (!reviewGeometry || reviewMeasurementOwner.current !== reviewGeometry)
      return;
    const sequence = ++reviewMeasurementSequence.current;
    reviewGeometry.onMeasured(null);
    const container = reviewGeometry.container();
    if (
      !container ||
      !reviewSpans.length ||
      reviewSpans.some((span) => !reviewTokens.current.has(span.key))
    )
      return;
    const rects: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];
    for (const span of reviewSpans) {
      // Relative to the actual native cell: includes CJK group, row, sentence,
      // paragraph/list padding. No estimated word widths or sentence fractions.
      reviewTokens.current.get(span.key)!.measureLayout(
        container,
        (x, y, width, height) => {
          if (
            reviewMeasurementOwner.current !== reviewGeometry ||
            sequence !== reviewMeasurementSequence.current
          )
            return;
          if (
            ![x, y, width, height].every(Number.isFinite) ||
            width <= 0 ||
            height <= 0
          ) {
            reviewMeasurementSequence.current++;
            return;
          }
          rects.push({ x, y, width, height });
          if (rects.length === reviewSpans.length)
            reviewGeometry.onMeasured(rects);
        },
        () => {
          if (sequence === reviewMeasurementSequence.current)
            reviewMeasurementSequence.current++;
        },
      );
    }
  }, [reviewGeometry, reviewSpans]);
  React.useLayoutEffect(() => {
    if (!reviewGeometry) return;
    reviewGeometry.measure = measureReviewTarget;
    measureReviewTarget();
    return () => {
      reviewMeasurementSequence.current++;
      reviewGeometry.measure = undefined;
      reviewGeometry.onMeasured(null);
    };
  }, [reviewGeometry, measureReviewTarget]);

  // A flowing sentence has no native wrapper to measure. Its first and last
  // units report coordinates in the paragraph cell, including wrapped lines.
  const flowLineGap = Math.max(richTokenLineGap, reservedHintGap ?? 0);
  const stackedGap = Math.max(wordWiseGap, reservedHintGap ?? 0);
  // A WordWise gutter is a Yoga margin, not part of native font metrics.
  // Scale the text in that same layout, once per sentence, not per word.
  const tokenTextStyle = tokenScale != null && tokenScale !== 1
    ? {
        ...themeValues.tokenTextStyle,
        fontSize: themeValues.tokenTextStyle.fontSize * tokenScale,
        lineHeight: richTokenLineHeight * tokenScale,
      }
    : themeValues.tokenTextStyle;
  const space = React.useContext(proseSpaceContext);
  const plainSpaceStyle = space
    ? {
        width: space.width,
        height: space.ascent,
        marginBottom: flowLineGap + space.descent,
      }
    : null;
  const sentenceLayoutReporter = React.useRef(onSentenceLayout);
  sentenceLayoutReporter.current = onSentenceLayout;
  const flowLayout = React.useMemo(() => {
    if (flowSeparator === undefined) return;
    let start: number | undefined;
    let end: number | undefined;
    let publishedStart: number | undefined;
    let publishedEnd: number | undefined;
    const report = (
      event: LayoutChangeEvent,
      first: boolean,
      last: boolean,
    ) => {
      const { y, height } = event.nativeEvent.layout;
      if (first) start = y;
      if (last) end = y + height;
      if (start === undefined || end === undefined || end < start) return;
      if (start === publishedStart && end === publishedEnd) return;
      publishedStart = start;
      publishedEnd = end;
      sentenceLayoutReporter.current?.(
        sentenceIndex,
        start,
        end - start + flowLineGap,
      );
    };
    return {
      first: (event: LayoutChangeEvent) => report(event, true, false),
      last: (event: LayoutChangeEvent) => report(event, false, true),
      only: (event: LayoutChangeEvent) => report(event, true, true),
    };
  }, [flowLineGap, flowSeparator, sentenceIndex, text]);

  const renderSpan = (
    span: NativeSentenceTokenSpan,
    inline: boolean,
    onUnitLayout?: (event: LayoutChangeEvent) => void,
    hintedTerms?: ReadonlySet<string>,
  ) => {
    if (span.hardBreak) {
      return (
        <View
          {...disableCssInteropProps}
          key={span.key}
          testID={`hard-break-${sentenceIndex}-${span.charStart ?? 0}`}
          style={hardBreakStyle}
        />
      );
    }
    // Whitespace spacers inside a collocation/phrase carry the phrase's
    // lookupText; keeping them pressable removes dead zones between the
    // words of a long phrase.
    const isHighlightedLookup = isVisibleLookupHighlightVariant(span.variant);
    const canPress =
      (!lightweight || preserveHydratedReviewTokenTree) &&
      Boolean(span.lookupText) &&
      isReadingLookupEligible(span.lookupText || "") &&
      (interactiveLookupScope === "all" || isHighlightedLookup);
    const shouldUseTokenBox =
      canPress || (span.variant !== "plain" && span.variant !== "word");
    // A transparent Android border still allocates a drawable. Keep the
    // same bottom inset on undecorated prose without installing the border.
    const bareFlowToken =
      Platform.OS === "android" &&
      inline &&
      (span.variant === "word" || span.variant === "plain") &&
      !span.layoutContinuesFromPrevious &&
      !span.layoutContinuesToNext &&
      !span.inlineSemantics?.some(
        (kind) => kind !== "emphasis" && kind !== "strong",
      );
    // A childless View's Yoga baseline is its bottom edge. Leave the descent
    // below it so the empty flex item wraps and aligns like the measured space.
    if (
      bareFlowToken &&
      plainSpaceStyle &&
      !onUnitLayout &&
      span.text === " " &&
      !span.lookupText &&
      !span.inlineSemantics?.length &&
      span.variant === "plain"
    )
      return (
        <View
          {...disableCssInteropProps}
          key={span.key}
          style={plainSpaceStyle}
        />
      );
    const tokenBoxStyle = bareFlowToken
      ? canPress
        ? [bareWordBoxStyle]
        : undefined
      : shouldUseTokenBox
        ? [
            // Keep the transparent bottom inset and original hit boxes. The
            // reader paints detected phrases once per line, not once per token.
            span.variant === "collocation"
              ? baseInteractiveTokenStyle
              : getNativeSentenceTokenStyle(
                  span.variant,
                  themeId,
                  isNativeSentenceStudyHighlightEmphasized(
                    span,
                    emphasizedStudyWordSet,
                    emphasizedStudyPhraseSet,
                  ),
                  Platform.OS === "android" && onReviewSelect && !inline
                    ? reviewSelected
                      ? "selected"
                      : "page"
                    : undefined,
                ),
            getNativeSentenceTokenJoinStyle(span),
          ]
        : undefined;
    // Root token Text hosts receive native View touch events. Preserve
    // movement/cancel tracking when there is no sentence row to bubble to.
    const inlineTouchProps =
      inline && canPress
        ? {
            onTouchMove: handleTokenTouchMove,
            onTouchCancel: handleTokenTouchCancel,
          }
        : undefined;
    const hintGeometry = inline
      ? span.lookupText && hintedTerms?.has(span.lookupText)
        ? wordWiseFlow?.geometry
        : undefined
      : wordWise
        ? wordWiseGeometry
        : undefined;

    const ink = underlineGeometry?.targets.get(span.key);
    const onTokenLayout =
      onUnitLayout ??
      (reviewSpanKeys.has(span.key) ? measureReviewTarget : undefined);
    return (
      <Text
        {...disableCssInteropProps}
        key={span.key}
        allowFontScaling={tokenScale == null}
        {...inlineTouchProps}
        ref={
          ink || hintGeometry || reviewSpanKeys.has(span.key)
            ? (node) => {
                if (ink) ink.node = node;
                if (hintGeometry) {
                  const key = nativeWordWiseTokenKey(sentenceIndex, span.key);
                  if (node) hintGeometry.tokens.set(key, node);
                  else hintGeometry.tokens.delete(key);
                }
                if (reviewSpanKeys.has(span.key)) {
                  if (node) reviewTokens.current.set(span.key, node);
                  else reviewTokens.current.delete(span.key);
                }
              }
            : undefined
        }
        onLayout={
          ink && underlineGeometry?.measureInJS
            ? (event) => {
                onTokenLayout?.(event);
                underlineGeometry?.invalidate?.();
              }
            : onTokenLayout
        }
        testID={
          canPress && span.lookupText
            ? `token-${sentenceIndex}-${span.lookupText}`
            : undefined
        }
        style={[
          bareFlowToken
            ? themeValues.bareFlowTokenStyle
            : tokenTextStyle,
          inline && flowLineGap > richTokenLineGap
            ? { marginBottom: flowLineGap }
            : !inline && stackedGap > 0
              ? { marginBottom: stackedGap }
              : undefined,
          ...(tokenBoxStyle || []),
          getNativeInlineSemanticStyle(span.inlineSemantics, themeId, tokenScale),
        ]}
        onPressIn={
          canPress
            ? (event: GestureResponderEvent) => handleTokenPressIn(span, event)
            : undefined
        }
        onPressOut={
          canPress
            ? (event: GestureResponderEvent) => handleTokenPressOut(span, event)
            : undefined
        }
        onPress={
          canPress
            ? (event?: GestureResponderEvent) => {
                event?.stopPropagation?.();
                if (
                  longPressedTokenRef.current === span.key ||
                  shouldSuppressCanceledTokenPress(span)
                ) {
                  return;
                }
                if (pendingTokenPressRef.current?.spanKey === span.key) {
                  return;
                }
                if (pendingFallbackCommitRef.current?.spanKey === span.key) {
                  return;
                }
                commitLookupOnce(span);
              }
            : undefined
        }
        onLongPress={
          canPress && readingGestures?.lookup
            ? (event: GestureResponderEvent) =>
                handleTokenLongPress(span, event)
            : undefined
        }
        pressRetentionOffset={canPress ? tokenPressRetentionOffset : undefined}
        suppressHighlighting={canPress ? true : undefined}
      >
        {span.text}
      </Text>
    );
  };

  const renderUnits = (inline: boolean, hintedTerms?: ReadonlySet<string>) =>
    layoutUnits.map((unit, index) => {
      const first = index === 0;
      const last = index === layoutUnits.length - 1;
      const reportLayout = inline
        ? first && last
          ? flowLayout?.only
          : first
            ? flowLayout?.first
            : last
              ? flowLayout?.last
              : undefined
        : undefined;
      // A grouped token can move without an onLayout on its inner Text.
      const hintGeometry =
        inline &&
        unit.spans.some(
          (span) => span.lookupText && hintedTerms?.has(span.lookupText),
        )
          ? wordWiseFlow?.geometry
          : undefined;
      const spaceAfter = inline && last ? flowSeparator : "";
      const containsGroupedInk =
        (unit.spans.length > 1 || spaceAfter) &&
        underlineGeometry?.measureInJS &&
        unit.spans.some((span) => underlineGeometry.targets.has(span.key));
      const onLayout =
        hintGeometry || containsGroupedInk
          ? (event: LayoutChangeEvent) => {
              reportLayout?.(event);
              hintGeometry?.changed();
              if (containsGroupedInk) underlineGeometry?.invalidate?.();
            }
          : reportLayout;
      if (unit.spans.length === 1 && !spaceAfter) {
        return renderSpan(unit.spans[0], inline, onLayout, hintedTerms);
      }
      return (
        <View
          {...disableCssInteropProps}
          key={unit.key}
          style={cjkNoBreakUnitStyle}
          onLayout={onLayout}
        >
          {unit.spans.map((span) =>
            renderSpan(span, inline, undefined, hintedTerms),
          )}
          {spaceAfter ? (
            <Text
              {...disableCssInteropProps}
              allowFontScaling={tokenScale == null}
              style={[
                tokenTextStyle,
                flowLineGap > richTokenLineGap && { marginBottom: flowLineGap },
              ]}
            >
              {spaceAfter}
            </Text>
          ) : null}
        </View>
      );
    });

  const requestSentenceHelp = (event: GestureResponderEvent) => {
    event.stopPropagation();
    if (!getScrollTouchState?.().isScrollActive)
      onReviewSelect?.(text, sentenceIndex, true);
  };
  const hintProps = {
    sentence: text,
    sentenceIndex,
    spans,
    knownWords,
    geometry: wordWiseGeometry,
    onGapChange: setWordWiseGap,
    hasReservedGap: reservedHintGap != null,
  };

  const handleContainerLayout = (event: LayoutChangeEvent) => {
    onSentenceLayout?.(
      sentenceIndex,
      event.nativeEvent.layout.y,
      event.nativeEvent.layout.height,
    );
    measureReviewTarget();
  };

  // Keep sentence/token geometry owners in the stacked presentation. Only a
  // paragraph end or an actual annotation lane adds a prose gap.
  const containerStyle = compactSpacing
    ? compactSentenceContainerStyle
    : paragraphContinues && wordWiseGap <= (reservedHintGap ?? 0)
      ? continuingParagraphSentenceContainerStyle
      : sentenceContainerStyle;

  const underlineLayer = underlineGeometry ? (
    <NativeCollocationUnderlines
      key={`${sentenceIndex}:${text}`}
      geometry={underlineGeometry}
      rowRef={flowRowRef ?? stackedRowRef}
      sentenceIndex={sentenceIndex}
      color={colors.learning.collocationUnderline}
      thickness={tokenBottomInset}
    />
  ) : null;

  if (flowSeparator !== undefined) {
    const renderFlowTokens = (hintedTerms?: ReadonlySet<string>) => (
      <>
        <NativeFirstLineIndent
          em={firstLineIndentEm}
          testID={`native-first-line-indent-${sentenceIndex}`}
        />
        {renderUnits(true, hintedTerms)}
        {underlineLayer}
      </>
    );
    return wordWiseFlow ? (
      <NativeWordWiseTips
        {...hintProps}
        flow={wordWiseFlow}
        renderFlowTokens={renderFlowTokens}
      />
    ) : (
      renderFlowTokens()
    );
  }

  const sentenceBody =
    useLightweightPlainText || useLookupScopedPlainText ? (
      <Text
        {...disableCssInteropProps}
        testID={
          useLookupScopedPlainText
            ? `native-review-plain-flow-${sentenceIndex}`
            : undefined
        }
        style={[
          themeValues.sentenceTextStyle,
          getNativeSourceTextStyle(textAlign),
        ]}
      >
        {lightweightRuns.map((run) => (
          <React.Fragment key={run.key}>
            {run.hardBreak ? (
              "\n"
            ) : (
              <Text
                {...disableCssInteropProps}
                style={getNativeInlineSemanticStyle(
                  run.inlineSemantics,
                  themeId,
                )}
              >
                {run.text}
              </Text>
            )}
          </React.Fragment>
        ))}
        {reviewSelected ? (
          <Text
            accessibilityRole="button"
            accessibilityLabel={t("learning:reviewWorkspace.help")}
            onPress={requestSentenceHelp}
            style={{
              color: colors.action.primaryBg,
              fontSize: 15,
              lineHeight: 34,
            }}
          >
             ?
          </Text>
        ) : null}
      </Text>
    ) : (
      renderTokenRow(wordWise ? <NativeWordWiseTips {...hintProps} /> : null)
    );

  function renderTokenRow(hintLayer: React.ReactElement | null) {
    return (
      <View
        {...disableCssInteropProps}
        testID={`native-token-row-${sentenceIndex}`}
        style={[nativeReadingTokenRowStyle, getNativeSourceRowStyle(textAlign)]}
        onTouchMove={handleTokenTouchMove}
        onTouchCancel={handleTokenTouchCancel}
        ref={wordWise || underlineGeometry ? setStackedRow : undefined}
        onLayout={
          wordWise || reviewGeometry
            ? (event) => {
                if (wordWise) {
                  wordWiseGeometry.rowWidth = event.nativeEvent.layout.width;
                  wordWiseGeometry.changed();
                }
                measureReviewTarget();
              }
            : undefined
        }
      >
        {requiresFirstLineLayout ? (
          <NativeFirstLineIndent
            em={firstLineIndentEm}
            testID={`native-first-line-indent-${sentenceIndex}`}
          />
        ) : null}
        {renderUnits(false)}
        {underlineLayer}
        {reviewSelected ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("learning:reviewWorkspace.help")}
            onPress={requestSentenceHelp}
            hitSlop={6}
            style={{
              width: 24,
              height: 24,
              borderRadius: 12,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
              borderColor: colors.action.primaryBg,
              marginLeft: 4,
            }}
          >
            <Text style={{ color: colors.action.primaryBg, fontSize: 13 }}>
              ?
            </Text>
          </Pressable>
        ) : null}
        {hintLayer}
      </View>
    );
  }

  if (onSentencePress || onReviewSelect) {
    return (
      <Pressable
        {...disableCssInteropProps}
        testID={`sentence-${sentenceIndex}`}
        onLayout={handleContainerLayout}
        onTouchStart={(event) => {
          selectionGesture.current = {
            x: event.nativeEvent.pageX,
            y: event.nativeEvent.pageY,
            canceled: false,
            started: Date.now(),
          };
        }}
        onTouchMove={(event) => {
          const state = selectionGesture.current;
          if (
            Math.hypot(
              event.nativeEvent.pageX - state.x,
              event.nativeEvent.pageY - state.y,
            ) >= 8
          )
            state.canceled = true;
        }}
        onTouchCancel={() => {
          selectionGesture.current.canceled = true;
        }}
        onPress={() => {
          const state = selectionGesture.current;
          if (onReviewSelect) {
            if (
              !state.canceled &&
              Date.now() - state.started < 500 &&
              !getScrollTouchState?.().isScrollActive
            )
              onReviewSelect(text, sentenceIndex);
          } else onSentencePress?.(text, sentenceIndex);
        }}
        style={[
          containerStyle,
          reviewSelected
            ? {
                backgroundColor: rgbaToken(
                  colors.action.primaryBgRgb,
                  reviewSelectionAlpha,
                ),
                borderRadius: 6,
              }
            : undefined,
        ]}
      >
        {sentenceBody}
      </Pressable>
    );
  }

  return (
    <View
      {...disableCssInteropProps}
      testID={`sentence-${sentenceIndex}`}
      onLayout={handleContainerLayout}
      style={containerStyle}
    >
      {sentenceBody}
    </View>
  );
});

export type { NativeSentenceProps };
