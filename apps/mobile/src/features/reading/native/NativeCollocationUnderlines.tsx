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
  groups: Map<string, Target[]>;
  invalidate?: () => void;
}

/** Keep the actual (possibly CJK/semantic-split) ink hosts in source order.
 * Interior spaces remain tappable but need neither refs nor measurements. */
export function useCollocationUnderlineGeometry(
  units: readonly NativeCjkFlexLayoutUnit[],
): UnderlineGeometry | undefined {
  // A marker or WordWise update can rebuild all the layout units without
  // changing a single collocation host. Own the measurements by those hosts,
  // not by the identity of the freshly tokenized sentence.
  const signature = React.useMemo(() => {
    const groups = new Map<number, string[]>();
    for (const unit of units) {
      for (const span of unit.spans) {
        const group = span.lookupGroupStart;
        if (
          span.variant !== "collocation" ||
          group == null ||
          !/\S/u.test(span.text)
        )
          continue;
        const keys = groups.get(group);
        if (keys) keys.push(span.key);
        else groups.set(group, [span.key]);
      }
    }
    return groups.size ? JSON.stringify([...groups]) : "";
  }, [units]);
  return React.useMemo(() => {
    if (!signature) return;
    const targets = new Map<string, Target>();
    const groups = new Map<string, Target[]>();
    for (const [group, keys] of JSON.parse(signature) as [number, string[]][]) {
      groups.set(
        JSON.stringify([group, keys]),
        keys.map((key) => {
          const target: Target = { group, node: null };
          targets.set(key, target);
          return target;
        }),
      );
    }
    return { targets, groups };
  }, [signature]);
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
  const [paint, setPaint] = React.useState<ReadonlyMap<string, Bars>>(
    () => new Map(),
  );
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
        const measurements = Array.from(
          geometry.groups,
          async ([key, targets]) => {
            const rects = await Promise.all(
              targets.map((target) => measureInk(target, row, offset)),
            );
            return [
              key,
              layoutCollocationUnderlines(rects, scale, thickness),
            ] as const;
          },
        );
        void Promise.all(measurements).then((groups) => {
          if (version !== measuredVersion || row !== rowRef.current) return;
          setPaint(new Map(groups));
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
      {Array.from(geometry.groups.keys(), (key) =>
        paint.get(key)?.map((bar, index) => (
          <View
            key={`${key}:${index}`}
            cssInterop={false}
            style={{
              position: "absolute",
              ...bar,
              borderRadius: bar.height / 2,
              backgroundColor: color,
            }}
          />
        )),
      )}
    </View>
  );
}
