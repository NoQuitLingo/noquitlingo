import type { components } from "@noquitlingo/api";

export type SourceTextAlign = NonNullable<
  components["schemas"]["ContentBlock"]["text_align"]
>;

export interface SourceTextLayout {
  first_line_indent_em?: number | null;
  text_align?: SourceTextAlign | null;
}

export interface ReadingTextLayout {
  firstLineIndentEm?: number;
  textAlign?: SourceTextAlign;
}

export const SOURCE_TEXT_ALIGNS: readonly SourceTextAlign[] = [
  "start",
  "end",
  "left",
  "right",
  "center",
  "justify",
];

/** Layout only: never prefix text or change sentence/token coordinates. */
export function getSourceTextLayout(
  source: SourceTextLayout,
  paragraphStart = true,
): ReadingTextLayout {
  const result: ReadingTextLayout = {};
  const indent = source.first_line_indent_em;
  if (
    typeof indent === "number" &&
    Number.isFinite(indent) &&
    indent >= 0 &&
    indent <= 4
  ) {
    result.firstLineIndentEm = paragraphStart ? indent : 0;
  }
  if (
    source.text_align != null &&
    SOURCE_TEXT_ALIGNS.includes(source.text_align)
  ) {
    result.textAlign = source.text_align;
  }
  return result;
}
