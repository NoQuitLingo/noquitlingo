import type { SourceTextAlign } from "@lumoralingo/shared";

const textStyles = {
  left: { textAlign: "left" as const },
  right: { textAlign: "right" as const },
  center: { textAlign: "center" as const },
};
const rowStyles = {
  left: { justifyContent: "flex-start" as const },
  right: { justifyContent: "flex-end" as const },
  center: { justifyContent: "center" as const },
};

function alignment(value: SourceTextAlign) {
  // Yoga word rows are not typographic full justification. Never add word gaps.
  return value === "center"
    ? "center"
    : value === "right" || value === "end"
      ? "right"
      : "left";
}

export const getNativeSourceTextStyle = (value?: SourceTextAlign) =>
  value === undefined ? undefined : textStyles[alignment(value)];

export const getNativeSourceRowStyle = (value?: SourceTextAlign) =>
  value === undefined ? undefined : rowStyles[alignment(value)];

export function nativeFirstLineWidth(
  em: number,
  fontSize: number,
  fontScale: number,
  availableWidth: number,
) {
  if (!Number.isFinite(em) || em <= 0 || em > 4) return 0;
  return Math.min(em * fontSize * fontScale, Math.max(0, availableWidth) * 0.3);
}
