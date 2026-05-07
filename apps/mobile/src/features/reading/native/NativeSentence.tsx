import React from "react";
import { Pressable, Text, View } from "react-native";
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
  onWordPress?: (
    word: string,
    sentence: string,
    sentenceIndex: number,
  ) => void;
  onSentencePress?: (sentence: string, sentenceIndex: number) => void;
}

const baseInteractiveTokenStyle = {
  paddingHorizontal: 2,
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

const tokenTextStyle = {
  ...sentenceTextStyle,
  lineHeight: 26,
};

const sentenceTokenRowStyle = {
  alignItems: "baseline" as const,
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
};

const sentenceContainerStyle = { marginBottom: 18 };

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
        paddingHorizontal: 4,
        paddingVertical: 2,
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

  return style;
};

export const NativeSentence = React.memo(function NativeSentence({
  text,
  sentenceIndex,
  rich = true,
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
  if (!rich) {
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
        <Text style={sentenceTextStyle}>{text}</Text>
      </Pressable>
    );
  }

  const spans = buildNativeSentenceTokenSpans({
    text,
    showHighlights,
    highlightSet,
    studyWordSet,
    studyPhraseSet,
    knownWords,
    collocations,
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
          if (!span.lookupText) {
            return (
              <Text key={span.key} style={sentenceTextStyle}>
                {span.text}
              </Text>
            );
          }

          return (
            <Pressable
              key={span.key}
              testID={`token-${sentenceIndex}-${span.lookupText}`}
              onPress={(event) => {
                event?.stopPropagation?.();
                onWordPress?.(span.lookupText!, text, sentenceIndex);
              }}
              style={[
                getNativeSentenceTokenStyle(span.variant),
                getNativeSentenceTokenJoinStyle(span),
              ]}
            >
              <Text style={tokenTextStyle}>{span.text}</Text>
            </Pressable>
          );
        })}
      </View>
    </Pressable>
  );
});

export type { NativeSentenceProps };
