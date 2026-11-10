import React, { memo, useEffect, useRef, useState } from "react";
import {
  Text,
  View,
  StyleSheet,
  processColor,
  type AccessibilityRole,
  type ColorValue,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  STREAMING_FADE_DURATION_MS,
  STREAMING_FADE_INITIAL_OPACITY,
  splitStreamingRevealPieces,
  type StreamingRevealRange,
} from "@lumoralingo/shared";

import { rgbaToken } from "../styles/tokens";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";

interface SimpleMarkdownProps {
  children: string;
  style?: StyleProp<TextStyle>;
  compact?: boolean;
  streamingTailPlan?: readonly StreamingRevealRange[];
}

interface FormattedPart {
  text: string;
  sourceStart: number;
  bold?: boolean;
  italic?: boolean;
}

interface FormattedPiece extends FormattedPart {
  revealStep: number | null;
}

// Android renders nested Text as a Fabric virtual node, so View opacity is
// ignored. Changing the text color alpha keeps the span inline and animatable.
function getStreamingFadeColor(color: ColorValue, opacity: number): ColorValue {
  const processedColor = processColor(color);
  if (typeof processedColor !== "number") return color;

  const argb = processedColor >>> 0;
  const sourceOpacity = ((argb >>> 24) & 255) / 255;
  const red = (argb >>> 16) & 255;
  const green = (argb >>> 8) & 255;
  const blue = argb & 255;
  return rgbaToken(`${red}, ${green}, ${blue}`, sourceOpacity * opacity);
}

const StreamingFadeText = memo(function StreamingFadeText({
  bold,
  children,
  color,
  italic,
}: {
  bold?: boolean;
  children: string;
  color: ColorValue;
  italic?: boolean;
}) {
  const themedStyles = useThemedStyles(styles);
  const [opacity, setOpacity] = useState(STREAMING_FADE_INITIAL_OPACITY);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    const startedAt = Date.now();
    const updateOpacity = () => {
      const progress = Math.min(
        1,
        (Date.now() - startedAt) / STREAMING_FADE_DURATION_MS,
      );
      setOpacity(
        STREAMING_FADE_INITIAL_OPACITY +
          (1 - STREAMING_FADE_INITIAL_OPACITY) * progress,
      );

      if (progress < 1) {
        frameRef.current = requestAnimationFrame(updateOpacity);
      }
    };

    frameRef.current = requestAnimationFrame(updateOpacity);
    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
      }
    };
  }, []);

  return (
    <Text
      accessible={false}
      style={[
        bold && themedStyles.bold,
        italic && themedStyles.italic,
        { color: getStreamingFadeColor(color, opacity) },
      ]}
      testID="streaming-fade-tail"
    >
      {children}
    </Text>
  );
});

function createFormattedPieces(
  parts: FormattedPart[],
  streamingTailPlan: readonly StreamingRevealRange[],
): FormattedPiece[] {
  return parts.flatMap((part) => {
    const pieces = splitStreamingRevealPieces(
      part.text,
      part.sourceStart,
      streamingTailPlan,
    );
    let nextPieceSourceStart = part.sourceStart;

    return pieces.map((piece) => {
      const sourceStart = nextPieceSourceStart;
      nextPieceSourceStart += piece.text.length;
      return {
        bold: part.bold,
        italic: part.italic,
        revealStep: piece.revealStep,
        sourceStart,
        text: piece.text,
      };
    });
  });
}

function renderFormattedPieces(
  pieces: FormattedPiece[],
  streamingFadeColor: ColorValue,
  boldStyle: StyleProp<TextStyle>,
  italicStyle: StyleProp<TextStyle>,
) {
  return pieces.map((piece) => {
    const isStreamingTail = piece.revealStep !== null;
    const textStyle = [piece.bold && boldStyle, piece.italic && italicStyle];
    const key = `${piece.sourceStart}:${isStreamingTail ? "tail" : "static"}`;

    return isStreamingTail ? (
      <StreamingFadeText
        bold={piece.bold}
        color={streamingFadeColor}
        italic={piece.italic}
        key={key}
      >
        {piece.text}
      </StreamingFadeText>
    ) : (
      <Text accessible={false} key={key} style={textStyle}>
        {piece.text}
      </Text>
    );
  });
}

function FormattedTextFlow({
  accessibilityLabel,
  accessibilityRole,
  layoutStyle,
  parts,
  streamingTailPlan,
  textStyle,
}: {
  accessibilityLabel?: string;
  accessibilityRole?: AccessibilityRole;
  layoutStyle?: StyleProp<ViewStyle>;
  parts: FormattedPart[];
  streamingTailPlan: readonly StreamingRevealRange[];
  textStyle: StyleProp<TextStyle>;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const pieces = createFormattedPieces(parts, streamingTailPlan);
  const streamingFadeColor =
    StyleSheet.flatten(textStyle)?.color ?? colors.text.primary;

  return (
    <Text
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityRole}
      accessible={accessibilityLabel ? true : undefined}
      style={[layoutStyle, textStyle]}
      testID={streamingTailPlan.length ? "streaming-text-flow" : undefined}
    >
      {renderFormattedPieces(
        pieces,
        streamingFadeColor,
        themedStyles.bold,
        themedStyles.italic,
      )}
    </Text>
  );
}

const EMPTY_STREAMING_TAIL_PLAN: readonly StreamingRevealRange[] = [];

// Appending to the current line must not reparse or rerender completed lines.
const MarkdownLine = memo(function MarkdownLine({
  line,
  sourceStart,
  style,
  compact,
  streamingTailPlan,
}: {
  line: string;
  sourceStart: number;
  style?: StyleProp<TextStyle>;
  compact: boolean;
  streamingTailPlan: readonly StreamingRevealRange[];
}) {
  const themedStyles = useThemedStyles(styles);
  // Check for headers
  const headerMatch = line.match(/^(#{1,6})\s+(.*)$/);
  if (headerMatch) {
    const level = headerMatch[1].length;
    const content = headerMatch[2];
    const contentSourceStart = sourceStart + line.length - content.length;
    // Parse formatting inside header too (e.g. **Bold** in header)
    const parts = parseFormatting(content, contentSourceStart);
    const accessibleText = parts
      .map((part) => part.text)
      .join("")
      .trim();

    const headerTextStyle = [
      themedStyles.header,
      themedStyles[`h${level}` as keyof typeof themedStyles],
      style,
    ];
    const headerSpacingStyle = [
      themedStyles.headerSpacing,
      compact && themedStyles.compactHeaderSpacing,
    ];

    return (
      <FormattedTextFlow
        accessibilityLabel={accessibleText || undefined}
        accessibilityRole="header"
        layoutStyle={headerSpacingStyle}
        parts={parts}
        streamingTailPlan={streamingTailPlan}
        textStyle={headerTextStyle}
      />
    );
  }

  // Check for bullet points
  const isBullet = line.trim().startsWith("- ");
  const isOrdered = /^\d+\.\s/.test(line.trim());

  let content = line;
  let contentSourceStart = sourceStart;
  let prefix = "";

  if (isBullet) {
    const trimmed = line.trim();
    const trimmedStart = line.indexOf(trimmed);
    content = trimmed.substring(2);
    contentSourceStart = sourceStart + trimmedStart + 2;
    prefix = "• ";
  } else if (isOrdered) {
    // Keep the number
  }

  // Parse bold and italic
  const parts = parseFormatting(content, contentSourceStart);
  const textStyle = [
    themedStyles.text,
    compact && themedStyles.compactText,
    style,
  ];
  const accessibleText = `${prefix}${parts
    .map((part) => part.text)
    .join("")}`.trim();

  return (
    <View
      style={[
        themedStyles.line,
        compact && themedStyles.compactLine,
        isBullet && themedStyles.bulletLine,
      ]}
    >
      {isBullet && (
        <Text accessible={false} style={[themedStyles.bullet, style]}>
          {prefix}
        </Text>
      )}
      <FormattedTextFlow
        accessibilityLabel={accessibleText || undefined}
        accessibilityRole={accessibleText ? "text" : undefined}
        layoutStyle={themedStyles.staticText}
        parts={parts}
        streamingTailPlan={streamingTailPlan}
        textStyle={textStyle}
      />
    </View>
  );
});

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
  streamingTailPlan = EMPTY_STREAMING_TAIL_PLAN,
}) => {
  if (!children) return null;

  const lines = children.split("\n");
  let lineSourceStart = 0;

  return (
    <View>
      {lines.map((line, index) => {
        const sourceStart = lineSourceStart;
        lineSourceStart += line.length + 1;
        return (
          <MarkdownLine
            key={index}
            line={line}
            sourceStart={sourceStart}
            style={style}
            compact={compact}
            streamingTailPlan={streamingTailPlan}
          />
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

const styles = createThemedStyles(({ colors }) => ({
  line: {
    flexDirection: "row",
    marginBottom: 4,
    flexWrap: "wrap",
  },
  headerSpacing: {
    marginBottom: 8,
    marginTop: 12,
  },
  compactHeaderSpacing: {
    marginBottom: 4,
    marginTop: 6,
  },
  header: {
    fontWeight: "bold",
    color: colors.text.primary,
  },
  h1: { fontSize: 24 },
  h2: { fontSize: 20 },
  h3: { fontSize: 18 },
  h4: { fontSize: 16 },
  h5: { fontSize: 14 },
  h6: { fontSize: 12 },
  bulletLine: {
    paddingStart: 8,
  },
  compactLine: {
    marginBottom: 1,
  },
  bullet: {
    marginEnd: 4,
    opacity: 0.7,
  },
  staticText: {
    flex: 1,
  },
  text: {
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
}));
