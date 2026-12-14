import React from "react";
import {
  findNodeHandle,
  StyleSheet,
  View,
  type LayoutRectangle,
  type Text,
} from "react-native";
import type { NativeCjkFlexLayoutUnit } from "./cjkFlexLayout";
import { ReadingDecoration, ReadingUnderlines } from "../../../../modules/reading-end-anchor";
import { useProseMetrics } from "./proseLayout";
import {
  layoutCollocationUnderlines,
  type CollocationInkBox,
} from "./collocationUnderlines";

type Target = { group: number; node: Text | null };
interface UnderlineGeometry {
  measureInJS: boolean;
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
    return { targets, groups, measureInJS: !ReadingUnderlines };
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

type UnderlineProps = {
  geometry: UnderlineGeometry;
  rowRef: React.RefObject<View | null>;
  sentenceIndex: number;
  color: string;
  thickness: number;
};

export function NativeCollocationUnderlines(props: UnderlineProps) {
  return ReadingUnderlines ? <NativeInk {...props} /> : <MeasuredInk {...props} />;
}

function NativeInk({ geometry, color, thickness, sentenceIndex }: UnderlineProps) {
  const [groups, setGroups] = React.useState<number[][]>([]);
  // Bind references once the text hosts exist. Keep them through a reflow;
  // the native view uses current bounds, never previously reported positions.
  React.useLayoutEffect(() => {
    const next = Array.from(geometry.groups.values(), (targets) =>
      targets.map(({ node }) => findNodeHandle(node) ?? 0),
    );
    if (next.length !== groups.length || next.some((tags, i) =>
      tags.length !== groups[i].length || tags.some((tag, j) => tag !== groups[i][j]),
    )) setGroups(next);
  });
  if (!ReadingUnderlines) return null;
  return (
    <ReadingUnderlines
      cssInterop={false}
      groups={groups}
      inkColor={color}
      thickness={thickness}
      testID={`collocation-underlines-${sentenceIndex}`}
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      style={StyleSheet.absoluteFill}
    />
  );
}

function MeasuredInk({
  geometry, rowRef, sentenceIndex, color, thickness,
}: UnderlineProps) {
  const origin = React.useRef<LayoutRectangle | null>(null);
  const { metrics, scale } = useProseMetrics();
  const [paint, setPaint] = React.useState<{
    metrics: string;
    width: number;
    bars: ReadonlyMap<string, Bars>;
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
          if (version !== measuredVersion || row !== rowRef.current || offset !== origin.current) return;
          setPaint({ metrics, width: offset.width, bars: new Map(groups) });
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
  }, [geometry, rowRef, scale, thickness, metrics]);

  return (
    <ReadingDecoration
      cssInterop={false}
      measuredWidth={paint?.width ?? 0}
      testID={`collocation-underlines-${sentenceIndex}`}
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) => {
        if (origin.current && origin.current.width !== layout.width) setPaint(null);
        origin.current = layout;
        geometry.invalidate?.();
      }}
    >
      {paint?.metrics === metrics && Array.from(geometry.groups.keys(), (key) =>
        paint.bars.get(key)?.map((bar, index) => (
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
    </ReadingDecoration>
  );
}
