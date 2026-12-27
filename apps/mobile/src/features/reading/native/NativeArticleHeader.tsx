import { useI18n } from "@noquitlingo/i18n/react";
import { useContext } from "react";
import { View } from "react-native";
import {
  ChromeFontScale,
  LayoutText as Text,
} from "../../../components/ui/ChromeText";
import { useBoundedViewport } from "../../../lib/mobileWindowInsets";
import { rgbaToken } from "../../../styles";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { NativeFirstLineIndent } from "./NativeFirstLineIndent";
import { getNativeSourceTextStyle } from "./sourceTextLayout";
import type { NativeArticleHeaderNode, NativeReadingNode } from "./types";

// Some EPUBs derive the navigation title from a heading and the first
// *interactive* sentence. Keep both authored nodes and their stable anchors;
// in that case the synthetic header only needs its mode and metadata.
export function hasAuthoredTitle(nodes: NativeReadingNode[]) {
  const [header, heading, body] = nodes;
  if (
    header?.kind !== "article-header" ||
    heading?.kind !== "heading" ||
    body?.kind !== "paragraph" ||
    body.sentences.length !== 1
  )
    return false;
  const normalize = (text: string) =>
    text
      .trim()
      .replace(/\s+/g, " ")
      .replace(/\s*—\s*/g, "—");
  return (
    normalize(header.title) ===
    normalize(`${heading.text}: ${body.sentences[0]}`)
  );
}

export function NativeArticleHeader({
  item,
  authoredTitle: titleInBody,
}: {
  item: NativeArticleHeaderNode;
  authoredTitle: boolean;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const fontScale = useContext(ChromeFontScale);
  const compact = useBoundedViewport() || fontScale > 1.3;
  // Keep the chapter title and separate metadata on ordinary phones. Only
  // rely on an equivalent title in the prose when the header needs to shrink.
  const authoredTitle = compact && titleInBody;
  const titleSize = 18 + 14 / Math.max(1, fontScale);
  return (
    <View
      style={{
        paddingHorizontal: 24,
        paddingTop: authoredTitle ? 24 : 40,
        paddingBottom: authoredTitle ? 4 : 34,
      }}
    >
      <View
        style={{
          alignItems: "center",
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: 12,
          rowGap: 6,
          marginBottom: authoredTitle ? 0 : 20,
        }}
      >
        <Text
          style={{
            backgroundColor: rgbaToken(colors.status.warningRgb, 0.12),
            borderColor: rgbaToken(colors.status.warningRgb, 0.28),
            borderRadius: 4,
            borderWidth: 1,
            color: compact ? colors.text.primary : colors.status.warning,
            maxWidth: "100%",
            fontSize: 10,
            fontWeight: "700",
            letterSpacing: 1.2,
            paddingHorizontal: 8,
            paddingVertical: 2,
            textTransform: "uppercase",
          }}
        >
          {t("reading:modeTitle")}
        </Text>
        <View
          style={{
            backgroundColor: rgbaToken(colors.status.warningRgb, 0.25),
            flex: 1,
            height: 1,
          }}
        />
        {authoredTitle && item.metaLine ? (
          <Text
            style={{
              color: colors.text.muted,
              fontSize: 11,
              flexShrink: 1,
              fontFamily: "monospace",
              textTransform: "uppercase",
            }}
          >
            {item.metaLine}
          </Text>
        ) : null}
      </View>

      {!authoredTitle && (
        <Text
          style={{
            color: colors.text.primary,
            fontFamily: "Merriweather",
            fontSize: titleSize,
            fontWeight: "700",
            letterSpacing: -0.6,
            lineHeight: titleSize + 6,
            marginBottom: item.metaLine ? 18 : 0,
            ...getNativeSourceTextStyle(item.textAlign),
          }}
        >
          <NativeFirstLineIndent
            em={item.firstLineIndentEm}
            fontSize={titleSize}
            inline
          />
          {item.title}
        </Text>
      )}

      {!authoredTitle && item.metaLine ? (
        <Text
          style={{
            borderTopColor: rgbaToken(colors.action.primaryBgRgb, 0.12),
            borderTopWidth: 1,
            color: colors.text.muted,
            fontFamily: "monospace",
            fontSize: 11,
            letterSpacing: 0.8,
            lineHeight: 18,
            paddingTop: 14,
            textTransform: "uppercase",
          }}
        >
          {item.metaLine}
        </Text>
      ) : null}
    </View>
  );
}
