import type { CSSProperties } from "react";
import type { ReadingTextLayout } from "@lumoralingo/shared";

/** Source instructions scale with Reader fonts and never insert prose bytes. */
export function getReadingTextStyle(
  layout: ReadingTextLayout,
  semanticRole?: string,
): CSSProperties {
  const style: CSSProperties = {};
  if (layout.firstLineIndentEm !== undefined) {
    style.textIndent =
      layout.firstLineIndentEm === 0
        ? 0
        : `min(${layout.firstLineIndentEm}em, 30%)`;
  }
  if (layout.textAlign !== undefined) style.textAlign = layout.textAlign;
  if (semanticRole === "blockquote") {
    style.marginInline = 0;
    style.paddingInlineStart = "min(1.25em, 8%)";
    style.paddingInlineEnd = 0;
    if (layout.textAlign === "justify") style.textAlign = "start";
  }
  return style;
}

const continuationSentenceStyle: CSSProperties = { textIndent: 0 };

/** SentenceBlock is block-level: later sentences must not inherit a new first line. */
export function getReadingSentenceStyle(
  layout: ReadingTextLayout,
  sentenceOffset: number,
): CSSProperties | undefined {
  return sentenceOffset > 0 && layout.firstLineIndentEm !== undefined
    ? continuationSentenceStyle
    : undefined;
}
