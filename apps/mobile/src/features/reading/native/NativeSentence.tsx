import React from "react";
import { Pressable, Text, View } from "react-native";
import type { Collocation } from "@lumoralingo/shared";
import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import type { NativeSentenceTokenVariant } from "./types";

interface NativeSentenceProps {
  text: string;
  sentenceIndex: number;
  showHighlights?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  collocations?: Collocation[];
  onSentenceLayout?: (sentenceIndex: number, localY: number) => void;
  onWordPress?: (
    word: string,
    sentence: string,
    sentenceIndex: number,
  ) => void;
  onSentencePress?: (sentence: string, sentenceIndex: number) => void;
}

const baseInteractiveTokenStyle = {
  color: "#1b1f24",
  paddingHorizontal: 2,
  borderRadius: 2,
};

export const getNativeSentenceTokenStyle = (
  variant: NativeSentenceTokenVariant,
): Record<string, unknown> => {
  switch (variant) {
    case "study-word":
      return {
        ...baseInteractiveTokenStyle,
        backgroundColor: "rgba(255, 192, 0, 0.1)",
        textDecorationLine: "underline",
        textDecorationColor: "#e6a817",
        borderRadius: 2,
      };
    case "study-phrase":
      return {
        ...baseInteractiveTokenStyle,
        paddingHorizontal: 4,
        paddingVertical: 1,
        backgroundColor: "rgba(255, 192, 0, 0.1)",
        textDecorationLine: "underline",
        textDecorationColor: "#e6a817",
        borderRadius: 2,
      };
    case "vocab":
      return {
        ...baseInteractiveTokenStyle,
        backgroundColor: "rgba(28, 28, 30, 0.05)",
        textDecorationLine: "underline",
        textDecorationStyle: "dotted",
        textDecorationColor: "rgba(28, 28, 30, 0.7)",
      };
    case "collocation":
      return {
        ...baseInteractiveTokenStyle,
        textDecorationLine: "underline",
        textDecorationColor: "rgba(0, 0, 0, 0.7)",
      };
    case "word":
      return baseInteractiveTokenStyle;
    case "plain":
    default:
      return {};
  }
};

export function NativeSentence({
  text,
  sentenceIndex,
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
        onSentenceLayout?.(sentenceIndex, event.nativeEvent.layout.y)
      }
      onPress={
        onSentencePress ? () => onSentencePress(text, sentenceIndex) : undefined
      }
      style={{ marginBottom: 18 }}
    >
      <View>
        <Text
          style={{
            color: "#1b1f24",
            fontSize: 18,
            lineHeight: 34,
            fontFamily: "Merriweather",
          }}
        >
          {spans.map((span) => {
            if (!span.lookupText) {
              return <Text key={span.key}>{span.text}</Text>;
            }

            return (
              <Text
                key={span.key}
                testID={`token-${sentenceIndex}-${span.lookupText}`}
                onPress={(event) => {
                  event?.stopPropagation?.();
                  onWordPress?.(span.lookupText!, text, sentenceIndex);
                }}
                style={getNativeSentenceTokenStyle(span.variant)}
              >
                {span.text}
              </Text>
            );
          })}
        </Text>
      </View>
    </Pressable>
  );
}

export type { NativeSentenceProps };
