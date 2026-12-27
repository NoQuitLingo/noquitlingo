import { useContext } from "react";
import { Text } from "react-native";
import {
  PodcastWordFocusContext,
  usePodcastWordTone,
} from "@noquitlingo/shared";
import { rgbaToken } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const READING_INK = 0.8;

function WordRun({ index, text }: { index: number; text: string }) {
  const tone = usePodcastWordTone(index);
  const { colors } = useMobileTheme();
  if (tone === "normal") return <Text>{text}</Text>;
  const release = typeof tone === "number" ? tone : 0;
  const color =
    tone === "spoken"
      ? colors.text.primary
      : rgbaToken(
          colors.surface.inverseRgb,
          READING_INK + (1 - READING_INK) * release,
        );
  return <Text style={{ color }}>{text}</Text>;
}

/** Split the ink inside the existing Text, never the lookup/phrase press target. */
export function PodcastFocusText({
  text,
  start,
}: {
  text: string;
  start: number;
}) {
  const focus = useContext(PodcastWordFocusContext);
  if (!focus) return text;
  const end = start + text.length;
  // Each lookup token owns a different range; don't scan the whole prefix
  // again for every token in a long, unpunctuated segment.
  let low = 0,
    high = focus.parts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (focus.parts[mid].end <= start) low = mid + 1;
    else high = mid;
  }
  const runs = [];
  for (let i = low; i < focus.parts.length; i++) {
    const part = focus.parts[i];
    if (part.start >= end) break;
    const from = Math.max(0, part.start - start);
    runs.push(
      <WordRun
        key={from}
        index={part.index}
        text={text.slice(from, part.end - start)}
      />,
    );
  }
  return runs.length ? runs : text;
}
