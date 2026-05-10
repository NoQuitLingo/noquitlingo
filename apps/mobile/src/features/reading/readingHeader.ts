import type { ViewStyle } from "react-native";

export const formatReadingMetaLine = ({
  filename,
  sentenceCount,
  wordCount,
}: {
  filename?: string | null;
  sentenceCount?: number | null;
  wordCount?: number | null;
}) => {
  const parts: string[] = [];
  if (filename?.trim()) {
    parts.push(filename.trim());
  }
  if (typeof sentenceCount === "number" && sentenceCount > 0) {
    parts.push(`${sentenceCount} sentence${sentenceCount === 1 ? "" : "s"}`);
  }
  if (typeof wordCount === "number" && wordCount > 0) {
    parts.push(`${wordCount} word${wordCount === 1 ? "" : "s"}`);
  }
  return parts.join(" · ");
};

export const formatLookupButtonLabel = (
  count: number,
  isLoading = false,
) => {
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
