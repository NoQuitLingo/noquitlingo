import type { I18nRuntime } from "@noquitlingo/i18n";
import type { ViewStyle } from "react-native";

const INTERNAL_READING_ARTIFACT_PATTERN =
  /^local(?:-|\s)cache(?:\s*[:/\\]|%2f|$)/i;
const MANAGED_EPUB_FILENAME_PATTERN =
  /^managed-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.epub$/i;

export const getReadingDisplayFilename = (
  filename?: string | null,
): string | null => {
  const normalized = filename?.trim();
  if (
    !normalized ||
    INTERNAL_READING_ARTIFACT_PATTERN.test(normalized) ||
    MANAGED_EPUB_FILENAME_PATTERN.test(normalized)
  ) {
    return null;
  }
  return normalized;
};

export type ReadingMetaLocalization = Pick<I18nRuntime, "formatter" | "t">;

export const formatReadingMetaLine = ({
  localization,
  filename,
  sentenceCount,
  wordCount,
}: {
  localization?: ReadingMetaLocalization;
  filename?: string | null;
  sentenceCount?: number | null;
  wordCount?: number | null;
}) => {
  const parts: string[] = [];
  const displayFilename = getReadingDisplayFilename(filename);
  if (displayFilename) {
    parts.push(displayFilename);
  }
  if (typeof sentenceCount === "number" && sentenceCount > 0) {
    parts.push(
      localization
        ? localization.t("reading:library.counts.sentence", {
            count: sentenceCount,
            formattedCount: localization.formatter.formatNumber(sentenceCount),
          })
        : `${sentenceCount} sentence${sentenceCount === 1 ? "" : "s"}`,
    );
  }
  if (typeof wordCount === "number" && wordCount > 0) {
    parts.push(
      localization
        ? localization.t("reading:library.counts.word", {
            count: wordCount,
            formattedCount: localization.formatter.formatNumber(wordCount),
          })
        : `${wordCount} word${wordCount === 1 ? "" : "s"}`,
    );
  }
  return parts.join(" · ");
};

export const formatLookupButtonLabel = (count: number, isLoading = false) => {
  if (isLoading) {
    return "LOOKUPS loading";
  }
  return count > 0 ? `LOOKUPS ${count}` : "LOOKUPS";
};

export const getReadingLookupTriggerStyle = (): ViewStyle => ({
  position: "absolute",
  right: 0,
  top: "50%",
  transform: [{ translateY: -32 }],
  borderRightWidth: 0,
  borderTopLeftRadius: 16,
  borderBottomLeftRadius: 16,
  elevation: 8,
  zIndex: 30,
});
