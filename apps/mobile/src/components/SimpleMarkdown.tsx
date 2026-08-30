import React, { memo, useMemo } from "react";
import {
  Text,
  View,
  StyleSheet,
  type StyleProp,
  type TextStyle,
} from "react-native";
import Animated, {
  Easing,
  FadeIn,
  ReduceMotion,
} from "react-native-reanimated";
import {
  splitStreamingRevealPieces,
  type StreamingRevealRange,
} from "@lumoralingo/shared";

import { colorTokens, motionTokens } from "../styles/tokens";

interface SimpleMarkdownProps {
  children: string;
  style?: StyleProp<TextStyle>;
  compact?: boolean;
  revealPlan?: readonly StreamingRevealRange[];
}

interface FormattedPart {
  text: string;
  sourceStart: number;
  bold?: boolean;
  italic?: boolean;
}

const StreamingRevealText = memo(function StreamingRevealText({
  children,
  revealStep,
  style,
}: {
  children: string;
  revealStep: number;
  style: StyleProp<TextStyle>;
}) {
  const entering = useMemo(
    () =>
      FadeIn.duration(motionTokens.duration.standard)
        .delay(revealStep * motionTokens.stagger.streamWord)
        .easing(Easing.out(Easing.cubic))
        .reduceMotion(ReduceMotion.System),
    [revealStep],
  );

  return (
    <Animated.Text
      entering={entering}
      style={style}
      testID="streaming-word-reveal"
    >
      {children}
    </Animated.Text>
  );
});

function renderFormattedParts(
  parts: FormattedPart[],
  revealPlan: readonly StreamingRevealRange[],
) {
  return parts.flatMap((part, partIndex) => {
    const textStyle = [part.bold && styles.bold, part.italic && styles.italic];
    const pieces = splitStreamingRevealPieces(
      part.text,
      part.sourceStart,
      revealPlan,
    );

    return pieces.map((piece, pieceIndex) =>
      piece.revealStep === null ? (
        <Text key={`${partIndex}:${pieceIndex}`} style={textStyle}>
          {piece.text}
        </Text>
      ) : (
        <StreamingRevealText
          key={`${partIndex}:${pieceIndex}:${piece.revealStep}`}
          revealStep={piece.revealStep}
          style={textStyle}
        >
          {piece.text}
        </StreamingRevealText>
      ),
    );
  });
}

/**
 * A lightweight Markdown renderer for React Native.
 * Supports:
 * - Bold: **text**
 * - Italic: *text*
 * - Bullet points: - item
 * - Numbered lists: 1. item (rendered as simple text for now)
 */
export const SimpleMarkdown: React.FC<SimpleMarkdownProps> = ({
  children,
  style,
  compact = false,
  revealPlan = [],
}) => {
  if (!children) return null;

  const lines = children.split("\n");
  let lineSourceStart = 0;

  return (
    <View>
      {lines.map((line, index) => {
        const currentLineSourceStart = lineSourceStart;
        lineSourceStart += line.length + 1;

        // Check for headers
        const headerMatch = line.match(/^(#{1,6})\s+(.*)$/);
        if (headerMatch) {
          const level = headerMatch[1].length;
          const content = headerMatch[2];
          const contentSourceStart =
            currentLineSourceStart + line.length - content.length;
          // Parse formatting inside header too (e.g. **Bold** in header)
          const parts = parseFormatting(content, contentSourceStart);

          return (
            <Text
              key={index}
              style={[
                styles.header,
                compact && styles.compactHeader,
                styles[`h${level}` as keyof typeof styles],
                style,
              ]}
            >
              {renderFormattedParts(parts, revealPlan)}
            </Text>
          );
        }

        // Check for bullet points
        const isBullet = line.trim().startsWith("- ");
        const isOrdered = /^\d+\.\s/.test(line.trim());

        let content = line;
        let contentSourceStart = currentLineSourceStart;
        let prefix = "";

        if (isBullet) {
          const trimmed = line.trim();
          const trimmedStart = line.indexOf(trimmed);
          content = trimmed.substring(2);
          contentSourceStart = currentLineSourceStart + trimmedStart + 2;
          prefix = "• ";
        } else if (isOrdered) {
          // Keep the number
        }

        // Parse bold and italic
        const parts = parseFormatting(content, contentSourceStart);

        return (
          <View
            key={index}
            style={[
              styles.line,
              compact && styles.compactLine,
              isBullet && styles.bulletLine,
            ]}
          >
            {isBullet && <Text style={[styles.bullet, style]}>{prefix}</Text>}
            <Text style={[styles.text, compact && styles.compactText, style]}>
              {renderFormattedParts(parts, revealPlan)}
            </Text>
          </View>
        );
      })}
    </View>
  );
};

function parseFormatting(text: string, sourceStart: number): FormattedPart[] {
  const parts: FormattedPart[] = [];
  const formattingPattern = /(\*\*(.+?)\*\*|\*(.+?)\*)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = formattingPattern.exec(text)) !== null) {
    if (match.index > cursor) {
      parts.push({
        text: text.slice(cursor, match.index),
        sourceStart: sourceStart + cursor,
      });
    }

    const isBold = match[2] !== undefined;
    const content = isBold ? match[2] : match[3];
    const markerWidth = isBold ? 2 : 1;
    parts.push({
      text: content,
      sourceStart: sourceStart + match.index + markerWidth,
      bold: isBold || undefined,
      italic: isBold ? undefined : true,
    });
    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) {
    parts.push({
      text: text.slice(cursor),
      sourceStart: sourceStart + cursor,
    });
  }

  return parts;
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    marginBottom: 4,
    flexWrap: "wrap",
  },
  header: {
    fontWeight: "bold",
    marginBottom: 8,
    marginTop: 12,
    color: colorTokens.text.primary,
  },
  compactHeader: {
    marginBottom: 4,
    marginTop: 6,
  },
  h1: { fontSize: 24 },
  h2: { fontSize: 20 },
  h3: { fontSize: 18 },
  h4: { fontSize: 16 },
  h5: { fontSize: 14 },
  h6: { fontSize: 12 },
  bulletLine: {
    paddingLeft: 8,
  },
  compactLine: {
    marginBottom: 1,
  },
  bullet: {
    marginRight: 4,
    opacity: 0.7,
  },
  text: {
    flex: 1,
    lineHeight: 24,
  },
  compactText: {
    lineHeight: 19,
  },
  bold: {
    fontWeight: "bold",
  },
  italic: {
    fontStyle: "italic",
  },
});
