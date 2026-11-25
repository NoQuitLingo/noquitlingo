import { memo, useMemo, useState } from "react";
import { I18nManager, Platform } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { PodcastReviewClipResponse } from "@lumoralingo/api";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { styles } from "./styles";

type PassageProps = {
  clip: PodcastReviewClipResponse;
  compact: boolean;
  fontScale: number;
};

function PassageInk({
  clip,
  compact,
  fontScale,
  width,
}: PassageProps & { width: number }) {
  // Only initialize native drawing for a measured passage. Painting real glyphs
  // into one blurred layer avoids exposing underlying native text nodes before reveal.
  const {
    Skia,
    Canvas,
    Paragraph,
    Group,
    Paint,
    Blur,
    Rect,
    FontWeight,
    TextAlign,
    TextDirection,
  } =
    require("@shopify/react-native-skia") as typeof import("@shopify/react-native-skia");
  const { colors } = useMobileTheme();
  const layout = useMemo(() => {
    const rtl = I18nManager.isRTL;
    const previous = clip.previous_context
      ?.trim()
      .split(/\s+/u)
      .slice(compact ? -6 : -16)
      .join(" ");
    const pieces = [
      { words: previous, selected: false },
      { words: clip.transcript, selected: true },
      { words: clip.next_context?.trim(), selected: false },
    ];
    let top = 6;
    const rows = pieces.flatMap(({ words, selected }, index) => {
      if (!words) return [];
      const inset = selected ? 12 : 0;
      const lineWidth = Math.max(1, width - 16 - inset);
      const paragraph = Skia.ParagraphBuilder.Make({
        textAlign: TextAlign.Start,
        textDirection: rtl ? TextDirection.RTL : TextDirection.LTR,
        maxLines: selected ? (compact ? 2 : 5) : compact ? 1 : 3,
        textStyle: {
          color: Skia.Color(
            selected ? colors.text.primary : colors.text.secondary,
          ),
          fontSize: (selected ? 21 : 15) * fontScale,
          fontFamilies: [
            Platform.OS === "ios" ? "Helvetica Neue" : "sans-serif",
          ],
          fontStyle: {
            weight: selected ? FontWeight.Medium : FontWeight.Normal,
          },
          heightMultiplier: 1.45,
        },
      })
        .addText(words)
        .build();
      paragraph.layout(lineWidth);
      const height = Math.ceil(paragraph.getHeight());
      const row = {
        index,
        selected,
        paragraph,
        x: 8 + (rtl ? 0 : inset),
        y: top,
        width: lineWidth,
        height,
      };
      top += height + 12;
      return [row];
    });
    return { rows, height: top - 12 + 6, railX: rtl ? width - 5 : 3 };
  }, [
    clip,
    compact,
    fontScale,
    width,
    colors,
    Skia,
    FontWeight,
    TextAlign,
    TextDirection,
  ]);
  const focus = layout.rows.find((row) => row.selected);
  return (
    <Canvas
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ height: layout.height }}
    >
      <Group
        layer={
          <Paint>
            <Blur blur={4.4 * fontScale} />
          </Paint>
        }
      >
        {layout.rows.map((row) => (
          <Paragraph
            key={row.index}
            paragraph={row.paragraph}
            x={row.x}
            y={row.y}
            width={row.width}
          />
        ))}
      </Group>
      {focus && (
        <Rect
          x={layout.railX}
          y={focus.y}
          width={2}
          height={focus.height}
          color={colors.text.secondary}
        />
      )}
    </Canvas>
  );
}

export const ClipTranscriptPreview = memo(function ClipTranscriptPreview({
  clip,
  compact,
  fontScale,
  onReveal,
}: PassageProps & { onReveal: () => void }) {
  const st = useThemedStyles(styles),
    { t } = useI18n();
  const [width, setWidth] = useState(0);
  return (
    <StyledPressable
      testID="clip-transcript-preview"
      style={st.previewTarget}
      accessible
      accessibilityRole="button"
      accessibilityLabel={t("podcast:clip.revealTranscript")}
      onPress={onReveal}
      onLayout={({ nativeEvent: { layout } }) =>
        setWidth(Math.floor(layout.width))
      }
    >
      {width > 0 && (
        <PassageInk
          clip={clip}
          compact={compact}
          fontScale={fontScale}
          width={width}
        />
      )}
    </StyledPressable>
  );
});
