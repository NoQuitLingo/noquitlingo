import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { BookOpen, FileText, Headphones, Images, Radio } from "lucide-react-native";

import { colorTokens, rgbaToken } from "../styles/tokens";

export type GeneratedCoverKind = "book" | "audio" | "comic" | "pdf" | "podcast";

type GeneratedCoverProps = {
  glyph: string;
  kind?: GeneratedCoverKind;
  label?: string;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  title: string;
};

export const getGeneratedCoverKind = (value?: string | null): GeneratedCoverKind => {
  const normalized = value?.trim().toLowerCase() ?? "";
  if (normalized.includes("audio")) return "audio";
  if (normalized.includes("podcast")) return "podcast";
  if (normalized.includes("comic") || normalized.includes("visual")) return "comic";
  if (normalized.includes("pdf")) return "pdf";
  return "book";
};

export const getGeneratedCoverLabel = (kind: GeneratedCoverKind) => {
  if (kind === "audio") return "Audio";
  if (kind === "podcast") return "Podcast";
  if (kind === "comic") return "Comic";
  if (kind === "pdf") return "PDF";
  return "Book";
};

const getKindIcon = (kind: GeneratedCoverKind) => {
  if (kind === "audio") return Headphones;
  if (kind === "podcast") return Radio;
  if (kind === "comic") return Images;
  if (kind === "pdf") return FileText;
  return BookOpen;
};

const getKindStyles = (kind: GeneratedCoverKind) => {
  if (kind === "audio") {
    return {
      backgroundColor: rgbaToken(colorTokens.surface.subtleRgb, 0.42),
      spineColor: rgbaToken(colorTokens.surface.inverseRgb, 0.18),
      washColor: rgbaToken(colorTokens.surface.cardRgb, 0.22),
    };
  }
  if (kind === "podcast") {
    return {
      backgroundColor: rgbaToken(colorTokens.action.secondaryBgRgb, 0.18),
      spineColor: rgbaToken(colorTokens.surface.inverseRgb, 0.28),
      washColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.15),
    };
  }
  if (kind === "comic") {
    return {
      backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.2),
      spineColor: rgbaToken(colorTokens.surface.inverseRgb, 0.3),
      washColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.14),
    };
  }
  if (kind === "pdf") {
    return {
      backgroundColor: rgbaToken(colorTokens.status.errorRgb, 0.13),
      spineColor: rgbaToken(colorTokens.surface.inverseRgb, 0.28),
      washColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.16),
    };
  }
  return {
    backgroundColor: rgbaToken(colorTokens.status.successRgb, 0.16),
    spineColor: rgbaToken(colorTokens.surface.inverseRgb, 0.3),
    washColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.14),
  };
};

export function GeneratedCover({
  compact = false,
  glyph,
  kind = "book",
  label,
  style,
  title,
}: GeneratedCoverProps) {
  const Icon = getKindIcon(kind);
  const displayLabel = label ?? getGeneratedCoverLabel(kind);
  const kindStyles = getKindStyles(kind);
  const textColor = colorTokens.text.primary;

  return (
    <View
      accessibilityLabel={`Generated cover for ${title}, ${displayLabel}`}
      style={[
        generatedCoverStyles.root,
        { backgroundColor: kindStyles.backgroundColor },
        compact ? generatedCoverStyles.rootCompact : null,
        style,
      ]}
    >
      <View
        style={[
          generatedCoverStyles.wash,
          { backgroundColor: kindStyles.washColor },
        ]}
      />
      <View
        style={[
          generatedCoverStyles.spine,
          { backgroundColor: kindStyles.spineColor },
        ]}
      >
        <View style={generatedCoverStyles.spineRule} />
      </View>
      <View
        style={
          compact ? generatedCoverStyles.headerCompact : generatedCoverStyles.header
        }
      >
        <Icon size={compact ? 10 : 16} color={textColor} />
        <Text
          style={compact ? generatedCoverStyles.typeCompact : generatedCoverStyles.type}
          numberOfLines={1}
        >
          {displayLabel}
        </Text>
      </View>
      {compact ? null : (
        <View style={generatedCoverStyles.titleBlock}>
          <Text style={generatedCoverStyles.title} numberOfLines={4}>
            {title}
          </Text>
        </View>
      )}
      {compact ? (
        <Text style={generatedCoverStyles.compactGlyph} numberOfLines={1}>
          {glyph}
        </Text>
      ) : null}
    </View>
  );
}

const generatedCoverStyles = StyleSheet.create({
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
    ...StyleSheet.absoluteFillObject,
    borderColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.3),
    borderWidth: 1,
    overflow: "hidden",
  },
  rootCompact: {
    borderWidth: 0,
  },
  compactGlyph: {
    bottom: 5,
    color: colorTokens.text.primary,
    fontSize: 9,
    fontWeight: "900",
    left: 8,
    position: "absolute",
    right: 5,
    textAlign: "center",
  },
  spine: {
    bottom: 0,
    left: 0,
    position: "absolute",
    top: 0,
    width: 18,
  },
  spineRule: {
    backgroundColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.28),
    bottom: 12,
    position: "absolute",
    right: 4,
    top: 12,
    width: 1,
  },
  title: {
    color: colorTokens.text.primary,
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
    color: colorTokens.text.primary,
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  typeCompact: {
    color: colorTokens.text.primary,
    fontSize: 7,
    fontWeight: "900",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  wash: {
    ...StyleSheet.absoluteFillObject,
  },
});
