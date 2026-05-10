import React from "react";
import { InteractionManager, Pressable, Text, View } from "react-native";
import type { Collocation } from "@lumoralingo/shared";
import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import type {
  NativeSentenceTokenSpan,
  NativeSentenceTokenVariant,
} from "./types";

interface NativeSentenceProps {
  text: string;
  sentenceIndex: number;
  rich?: boolean;
  renderMode?: NativeSentenceRenderMode;
  showHighlights?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  collocations?: Collocation[];
  onSentenceLayout?: (
    sentenceIndex: number,
    localY: number,
    height?: number,
  ) => void;
  onWordPress?: (word: string, sentence: string, sentenceIndex: number) => void;
  onSentencePress?: (sentence: string, sentenceIndex: number) => void;
}

export type NativeSentenceRenderMode = "plain" | "visualRich" | "interactive";

const baseInteractiveTokenStyle = {
  paddingHorizontal: 2,
  borderBottomColor: "transparent",
  borderBottomWidth: 1.5,
  borderStyle: "solid" as const,
  borderRadius: 2,
  flexShrink: 0,
  maxWidth: "100%" as const,
};

const studyHighlightStyle = {
  backgroundColor: "rgba(255, 192, 0, 0.1)",
  borderBottomColor: "#e6a817",
  borderBottomWidth: 1.5,
  borderRadius: 4,
  borderStyle: "solid",
};

const sentenceTextStyle = {
  color: "#1b1f24",
  fontSize: 18,
  lineHeight: 34,
  fontFamily: "Merriweather",
};

const richTokenLineHeight = 22;

const tokenTextStyle = {
  ...sentenceTextStyle,
  lineHeight: richTokenLineHeight,
  marginBottom: sentenceTextStyle.lineHeight - richTokenLineHeight,
};

const sentenceTokenRowStyle = {
  alignItems: "baseline" as const,
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
};

const sentenceContainerStyle = { marginBottom: 18 };
const tokenPressRetentionOffset = { top: 8, bottom: 8, left: 4, right: 4 };

const WORD_TOKEN_PATTERN = "[\\p{L}\\p{N}]+(?:['’-][\\p{L}\\p{N}]+)*";
const WORD_TOKEN_REGEX = new RegExp(WORD_TOKEN_PATTERN, "gu");

type NativeSentenceMarkerHighlightEvent = {
  lookupText: string;
  sourceSentenceIndex: number;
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

export const getNativeSentenceTokenStyle = (
  variant: NativeSentenceTokenVariant,
): Record<string, unknown> => {
  switch (variant) {
    case "study-word":
      return {
        ...baseInteractiveTokenStyle,
        ...studyHighlightStyle,
      };
    case "study-phrase":
      return {
        ...baseInteractiveTokenStyle,
        ...studyHighlightStyle,
      };
    case "vocab":
      return {
        ...baseInteractiveTokenStyle,
        backgroundColor: "rgba(28, 28, 30, 0.05)",
        borderBottomColor: "rgba(28, 28, 30, 0.7)",
        borderBottomWidth: 1.5,
        borderStyle: "dotted",
      };
    case "collocation":
      return {
        ...baseInteractiveTokenStyle,
        borderBottomColor: "rgba(0, 0, 0, 0.7)",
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

export const getNativeSentenceTokenJoinStyle = (
  span: NativeSentenceTokenSpan,
): Record<string, unknown> => {
  const isJoinedVariant =
    span.variant === "collocation" || span.variant === "study-phrase";
  if (!isJoinedVariant) {
    return {};
  }

  const style: Record<string, unknown> = {};

  if (span.continuesFromPrevious) {
    style.marginLeft = -1;
    style.borderTopLeftRadius = 0;
    style.borderBottomLeftRadius = 0;
  }

  if (span.continuesToNext) {
    style.borderTopRightRadius = 0;
    style.borderBottomRightRadius = 0;
  }

  if (!/\S/.test(span.text)) {
    style.paddingHorizontal = 0;
  }

  return style;
};

export const NativeSentence = React.memo(function NativeSentence({
  text,
  sentenceIndex,
  rich = true,
  renderMode,
  showHighlights = true,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  knownWords,
  collocations,
  onSentenceLayout,
  onWordPress,
  onSentencePress,
}: NativeSentenceProps) {
  const [localStudyWordSet, setLocalStudyWordSet] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [localStudyPhraseSet, setLocalStudyPhraseSet] = React.useState<
    Set<string>
  >(() => new Set());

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

  React.useEffect(() => {
    setLocalStudyWordSet((prev) => (prev.size === 0 ? prev : new Set()));
    setLocalStudyPhraseSet((prev) => (prev.size === 0 ? prev : new Set()));
  }, [sentenceIndex, text]);

  React.useEffect(() => {
    if (!rich) {
      return undefined;
    }

    const listener = (event: NativeSentenceMarkerHighlightEvent) => {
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
  }, [addLocalMarkerHighlight, rich, sentenceIndex, text]);

  const effectiveStudyWordSet = React.useMemo(() => {
    if (localStudyWordSet.size === 0) {
      return studyWordSet;
    }
    const next = new Set(studyWordSet || []);
    localStudyWordSet.forEach((word) => next.add(word));
    return next;
  }, [localStudyWordSet, studyWordSet]);

  const effectiveStudyPhraseSet = React.useMemo(() => {
    if (localStudyPhraseSet.size === 0) {
      return studyPhraseSet;
    }
    const next = new Set(studyPhraseSet || []);
    localStudyPhraseSet.forEach((phrase) => next.add(phrase));
    return next;
  }, [localStudyPhraseSet, studyPhraseSet]);

  const effectiveRenderMode: NativeSentenceRenderMode = renderMode ||
    (rich ? "interactive" : "plain");

  const handleLookupPress = React.useCallback(
    (lookupText: string) => {
      addLocalMarkerHighlight(lookupText);
      scheduleMarkerHighlightBroadcast({
        lookupText,
        sourceSentenceIndex: sentenceIndex,
      });
      onWordPress?.(lookupText, text, sentenceIndex);
    },
    [addLocalMarkerHighlight, onWordPress, sentenceIndex, text],
  );

  if (effectiveRenderMode === "plain") {
    return (
      <Pressable
        testID={`sentence-${sentenceIndex}`}
        onLayout={(event) =>
          onSentenceLayout?.(
            sentenceIndex,
            event.nativeEvent.layout.y,
            event.nativeEvent.layout.height,
          )
        }
        onPress={
          onSentencePress
            ? () => onSentencePress(text, sentenceIndex)
            : undefined
        }
        style={sentenceContainerStyle}
      >
        <Text style={sentenceTextStyle}>{text}</Text>
      </Pressable>
    );
  }

  const spans = buildNativeSentenceTokenSpans({
    text,
    showHighlights,
    highlightSet,
    studyWordSet: effectiveStudyWordSet,
    studyPhraseSet: effectiveStudyPhraseSet,
    knownWords,
    collocations,
    preserveWordBoundaries: true,
  });

  return (
    <Pressable
      testID={`sentence-${sentenceIndex}`}
      onLayout={(event) =>
        onSentenceLayout?.(
          sentenceIndex,
          event.nativeEvent.layout.y,
          event.nativeEvent.layout.height,
        )
      }
      onPress={
        onSentencePress ? () => onSentencePress(text, sentenceIndex) : undefined
      }
      style={sentenceContainerStyle}
    >
      <View style={sentenceTokenRowStyle}>
        {spans.map((span) => {
          const canPress = effectiveRenderMode === "interactive" && !!span.lookupText;
          const shouldUseTokenBox =
            canPress || (span.variant !== "plain" && span.variant !== "word");
          const tokenBoxStyle = shouldUseTokenBox
            ? [
                getNativeSentenceTokenStyle(span.variant),
                getNativeSentenceTokenJoinStyle(span),
              ]
            : undefined;

          return (
            <Text
              key={span.key}
              testID={
                canPress && span.lookupText
                  ? `token-${sentenceIndex}-${span.lookupText}`
                  : undefined
              }
              style={[tokenTextStyle, tokenBoxStyle]}
              onPress={
                canPress
                  ? (event: any) => {
                      event?.stopPropagation?.();
                      handleLookupPress(span.lookupText!);
                    }
                  : undefined
              }
              pressRetentionOffset={canPress ? tokenPressRetentionOffset : undefined}
              suppressHighlighting={canPress ? true : undefined}
            >
              {span.text}
            </Text>
          );
        })}
      </View>
    </Pressable>
  );
});

export type { NativeSentenceProps };
