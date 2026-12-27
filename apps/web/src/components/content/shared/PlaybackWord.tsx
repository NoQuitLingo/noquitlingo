import type { CSSProperties, ReactNode } from "react";
import { usePodcastWordTone } from "@noquitlingo/shared";

// Leave lookup and study decorations on their existing parent. The same text
// nodes stay mounted as speech advances, including inside a multi-word phrase.
export function PlaybackWord({
  index,
  children,
}: {
  index: number;
  children: ReactNode;
}) {
  const tone = usePodcastWordTone(index);
  return (
    <span
      className="podcast-focus-word"
      data-active-transcript-span={tone === "spoken" || undefined}
      data-subdued={tone === "quiet" || typeof tone === "number" || undefined}
      style={
        typeof tone === "number"
          ? ({ "--podcast-word-release": tone } as CSSProperties)
          : undefined
      }
    >
      {children}
    </span>
  );
}
