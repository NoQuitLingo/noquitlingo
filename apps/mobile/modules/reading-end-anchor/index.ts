import { requireNativeView, requireOptionalNativeModule } from "expo";
import { createElement } from "react";
import { Platform, View, type ViewProps } from "react-native";

export type SectionPosition = { y: number; width: number; body: number };

// Older clients retain the JS correction until their next native build.
const native = Platform.OS === "ios"
  ? requireOptionalNativeModule<{ canPinSection?: boolean; canDrawUnderlines?: boolean; canFitReflow?: boolean; canSettleReflow?: boolean; canRestoreOffset?: boolean; canAnchorViewport?: boolean; canAnchorRow?: boolean; canSampleParagraph?: boolean }>("ReadingEndAnchor")
  : null;

export const PinnedSection = native?.canPinSection
  ? requireNativeView<ViewProps>("ReadingEndAnchor", "PinnedSectionView")
  : null;

export const ReflowPane = native?.canFitReflow
  ? requireNativeView<ViewProps>("ReadingEndAnchor", "ReflowPaneView")
  : View;

const NativeReflowBoundary = native?.canSettleReflow
  ? requireNativeView<ViewProps>("ReadingEndAnchor", "ReflowBoundaryView")
  : null;

export function ReflowBoundary() {
  return NativeReflowBoundary
    ? createElement(NativeReflowBoundary, {
        pointerEvents: "none",
        accessible: false,
        style: { position: "absolute", width: 1, height: 1 },
      })
    : null;
}

export const ReadingUnderlines = native?.canDrawUnderlines
  ? requireNativeView<ViewProps & {
      groups: number[][];
      inkColor: string;
      thickness: number;
    }>("ReadingEndAnchor", "ReadingUnderlineView")
  : null;

export const canRestoreOffset = native?.canRestoreOffset;
export const canAnchorRow = native?.canAnchorRow;
export const canAnchorViewport = native?.canAnchorViewport;
export const canSampleParagraph = native?.canSampleParagraph;

export const ReadingAnchor = native
    ? requireNativeView<ViewProps & { horizontal?: boolean; followViewport?: boolean; fraction?: number; sampleWidth?: number; rowOffset?: number; endGap?: number; returnOffset?: number; section?: SectionPosition }>(
        "ReadingEndAnchor",
      )
    : null;

type DecorationProps = ViewProps & { measuredWidth: number; measuredFontScale?: number };

export const ReadingDecoration = ReadingAnchor
  ? requireNativeView<DecorationProps>(
      "ReadingEndAnchor",
      "ReadingDecorationView",
    )
  : ({ measuredWidth: _, measuredFontScale: _scale, ...props }: DecorationProps) =>
      createElement(View, props);
