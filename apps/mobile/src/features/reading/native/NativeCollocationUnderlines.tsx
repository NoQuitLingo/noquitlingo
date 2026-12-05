import React from "react";
import {
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutRectangle,
  type Text,
} from "react-native";
import type { NativeCjkFlexLayoutUnit } from "./cjkFlexLayout";
import {
  layoutCollocationUnderlines,
  type CollocationInkBox,
} from "./collocationUnderlines";

type Target = { group: number; node: Text | null };
interface UnderlineGeometry {
  targets: Map<string, Target>;
  invalidate?: () => void;
}

/** Keep the actual (possibly CJK/semantic-split) ink hosts in source order.
 * Interior spaces remain tappable but need neither refs nor measurements. */
export function createCollocationUnderlineGeometry(
  units: readonly NativeCjkFlexLayoutUnit[],
): UnderlineGeometry | undefined {
  let geometry: UnderlineGeometry | undefined;
  for (const unit of units) {
    for (const span of unit.spans) {
      if (
        span.variant !== "collocation" ||
        span.lookupGroupStart == null ||
        !/\S/u.test(span.text)
      )
        continue;
      geometry ??= { targets: new Map() };
      geometry.targets.set(span.key, {
        group: span.lookupGroupStart,
        node: null,
      });
    }
  }
  return geometry;
}

function measureInk(
  { group, node }: Target,
  row: View,
  offset: LayoutRectangle,
) {
  if (!node) return null;
  return new Promise<CollocationInkBox | null>((resolve) => {
    node.measureLayout(
      row,
      (x, y, width, height) => {
        resolve(
          width > 0 && height > 0
            ? { group, x: x - offset.x, y: y - offset.y, width, height }
            : null,
        );
      },
      () => resolve(null),
    );
  });
}

type Bars = ReturnType<typeof layoutCollocationUnderlines>;

export function NativeCollocationUnderlines({
  geometry,
  rowRef,
  sentenceIndex,
  color,
  thickness,
}: {
  geometry: UnderlineGeometry;
  rowRef: React.RefObject<View | null>;
  sentenceIndex: number;
  color: string;
  thickness: number;
}) {
  const origin = React.useRef<LayoutRectangle | null>(null);
  const { scale } = useWindowDimensions();
  const [paint, setPaint] = React.useState<{
    owner: UnderlineGeometry;
    bars: Bars;
  } | null>(null);
  React.useLayoutEffect(() => {
    let version = 0;
    let frame: number | undefined;
    const invalidate = () => {
      version++;
      if (!origin.current || !rowRef.current || frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const row = rowRef.current;
        const offset = origin.current;
        const measuredVersion = version;
        if (!row || !offset) return;
        // Nested punctuation groups can move without relaying out their Text.
        // Measure against the actual paragraph/stacked row, never the viewport.
        const boxes = Array.from(geometry.targets.values(), (target) =>
          measureInk(target, row, offset),
        );
        void Promise.all(boxes).then((rects) => {
          if (version !== measuredVersion || row !== rowRef.current) return;
          const bars = layoutCollocationUnderlines(rects, scale, thickness);
          setPaint({ owner: geometry, bars });
        });
      });
    };
    geometry.invalidate = invalidate;
    invalidate(); // Late collocations can reuse already laid-out token hosts.
    return () => {
      version++;
      if (frame !== undefined) cancelAnimationFrame(frame);
      geometry.invalidate = undefined;
    };
  }, [geometry, rowRef, scale, thickness]);

  return (
    <View
      cssInterop={false}
      testID={`collocation-underlines-${sentenceIndex}`}
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) => {
        origin.current = layout;
        geometry.invalidate?.();
      }}
    >
      {paint?.owner === geometry &&
        paint.bars.map((bar, index) => (
          <View
            key={index}
            cssInterop={false}
            style={{
              position: "absolute",
              ...bar,
              borderRadius: bar.height / 2,
              backgroundColor: color,
            }}
          />
        ))}
    </View>
  );
}
