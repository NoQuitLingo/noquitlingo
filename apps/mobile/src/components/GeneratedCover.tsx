import type { I18nRuntime, MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  BookOpen,
  FileText,
  Headphones,
  Images,
  Radio,
} from "lucide-react-native";

import { rgbaToken, type ColorTokens } from "../styles/tokens";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";

export type GeneratedCoverKind = "book" | "audio" | "comic" | "pdf" | "podcast";

type GeneratedCoverProps = {
  glyph: string;
  kind?: GeneratedCoverKind;
  label?: string;
  compact?: boolean;
  /** Typeset artwork can stay fixed when a separate accessible title scales. */
  maxFontSizeMultiplier?: number;
  style?: StyleProp<ViewStyle>;
  title: string;
};

export const getGeneratedCoverKind = (
  value?: string | null,
): GeneratedCoverKind => {
  const normalized = value?.trim().toLowerCase() ?? "";
  if (normalized.includes("audio")) return "audio";
  if (normalized.includes("podcast")) return "podcast";
  if (normalized.includes("comic") || normalized.includes("visual"))
    return "comic";
  if (normalized.includes("pdf")) return "pdf";
  return "book";
};

const GENERATED_COVER_LABEL_KEYS: Record<GeneratedCoverKind, MessageKey> = {
  book: "sources:library.generatedCover.kinds.book",
  audio: "sources:library.generatedCover.kinds.audio",
  comic: "sources:library.generatedCover.kinds.comic",
  pdf: "sources:library.generatedCover.kinds.pdf",
  podcast: "sources:library.generatedCover.kinds.podcast",
};

export const getGeneratedCoverLabel = (
  kind: GeneratedCoverKind,
  t: I18nRuntime["t"],
) => t(GENERATED_COVER_LABEL_KEYS[kind]);

const getKindIcon = (kind: GeneratedCoverKind) => {
  if (kind === "audio") return Headphones;
  if (kind === "podcast") return Radio;
  if (kind === "comic") return Images;
  if (kind === "pdf") return FileText;
  return BookOpen;
};

const getKindStyles = (kind: GeneratedCoverKind, colors: ColorTokens) => {
  if (kind === "audio") {
    return {
      backgroundColor: rgbaToken(colors.surface.subtleRgb, 0.42),
      spineColor: rgbaToken(colors.surface.inverseRgb, 0.18),
      washColor: rgbaToken(colors.surface.cardRgb, 0.22),
    };
  }
  if (kind === "podcast") {
    return {
      backgroundColor: rgbaToken(colors.action.secondaryBgRgb, 0.18),
      spineColor: rgbaToken(colors.surface.inverseRgb, 0.28),
      washColor: rgbaToken(colors.overlay.whiteRgb, 0.15),
    };
  }
  if (kind === "comic") {
    return {
      backgroundColor: rgbaToken(colors.status.warningRgb, 0.2),
      spineColor: rgbaToken(colors.surface.inverseRgb, 0.3),
      washColor: rgbaToken(colors.overlay.whiteRgb, 0.14),
    };
  }
  if (kind === "pdf") {
    return {
      backgroundColor: rgbaToken(colors.status.errorRgb, 0.13),
      spineColor: rgbaToken(colors.surface.inverseRgb, 0.28),
      washColor: rgbaToken(colors.overlay.whiteRgb, 0.16),
    };
  }
  return {
    backgroundColor: rgbaToken(colors.status.successRgb, 0.16),
    spineColor: rgbaToken(colors.surface.inverseRgb, 0.3),
    washColor: rgbaToken(colors.overlay.whiteRgb, 0.14),
  };
};

export function GeneratedCover({
  compact = false,
  kind = "book",
  label,
  maxFontSizeMultiplier,
  style,
  title,
}: GeneratedCoverProps) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedGeneratedCoverStyles = useThemedStyles(generatedCoverStyles);
  const Icon = getKindIcon(kind);
  const displayLabel = label ?? getGeneratedCoverLabel(kind, t);
  const kindStyles = getKindStyles(kind, colors);
  const textColor = colors.text.primary;

  return (
    <View
      accessibilityLabel={t("sources:library.generatedCover.accessibility", {
        title,
        kind: displayLabel,
      })}
      style={[
        themedGeneratedCoverStyles.root,
        { backgroundColor: kindStyles.backgroundColor },
        compact ? themedGeneratedCoverStyles.rootCompact : null,
        style,
      ]}
    >
      <View
        style={[
          themedGeneratedCoverStyles.wash,
          { backgroundColor: kindStyles.washColor },
        ]}
      />
      <View
        style={[
          themedGeneratedCoverStyles.spine,
          { backgroundColor: kindStyles.spineColor },
        ]}
      >
        <View style={themedGeneratedCoverStyles.spineRule} />
      </View>
      <View
        style={
          compact
            ? themedGeneratedCoverStyles.headerCompact
            : themedGeneratedCoverStyles.header
        }
      >
        <Icon size={compact ? 10 : 16} color={textColor} />
        <Text
          style={
            compact
              ? themedGeneratedCoverStyles.typeCompact
              : themedGeneratedCoverStyles.type
          }
          numberOfLines={1}
          maxFontSizeMultiplier={maxFontSizeMultiplier}
        >
          {displayLabel}
        </Text>
      </View>
      {compact ? null : (
        <View style={themedGeneratedCoverStyles.titleBlock}>
          <Text
            style={themedGeneratedCoverStyles.title}
            numberOfLines={4}
            maxFontSizeMultiplier={maxFontSizeMultiplier}
          >
            {title}
          </Text>
        </View>
      )}
    </View>
  );
}

const generatedCoverStyles = createThemedStyles(({ colors }) => ({
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    left: 30,
    position: "absolute",
    right: 12,
    top: 14,
  },
  headerCompact: {
    alignItems: "center",
    flexDirection: "row",
    gap: 3,
    left: 9,
    position: "absolute",
    right: 5,
    top: 6,
  },
  root: {
    ...StyleSheet.absoluteFill,
    borderColor: rgbaToken(colors.overlay.whiteRgb, 0.3),
    borderWidth: 1,
    overflow: "hidden",
  },
  rootCompact: {
    borderWidth: 0,
  },
  spine: {
    bottom: 0,
    left: 0,
    position: "absolute",
    top: 0,
    width: 18,
  },
  spineRule: {
    backgroundColor: rgbaToken(colors.overlay.whiteRgb, 0.28),
    bottom: 12,
    position: "absolute",
    right: 4,
    top: 12,
    width: 1,
  },
  title: {
    color: colors.text.primary,
    fontFamily: "serif",
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 20,
  },
  titleBlock: {
    left: 30,
    position: "absolute",
    right: 14,
    top: "28%",
  },
  type: {
    color: colors.text.primary,
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  typeCompact: {
    color: colors.text.primary,
    fontSize: 7,
    fontWeight: "900",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  wash: {
    ...StyleSheet.absoluteFill,
  },
}));
