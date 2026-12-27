import {
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { Pressable, Text, View } from "react-native";
import {
  ReadingAnchor,
  ReadingDecoration,
} from "../../../../modules/reading-end-anchor";
import { useProseMetrics } from "./proseLayout";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  canonicalizeLexicalText,
  layoutWordWiseHints,
  ReadingWordWiseContext,
  useReadingWordWiseSentence,
  type ReadingWordWiseController,
  type ReadingWordWiseHint,
  type WordWiseAnchor,
  type WordWiseRect,
} from "@noquitlingo/shared";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import {
  recordWordWisePlacement,
  WORDWISE_TRACE_ENABLED,
  type MobileWordWiseTraceStage,
} from "../../diagnostics/wordWiseTrace";
import type { NativeSentenceTokenSpan } from "./types";

const nativeOnly = { cssInterop: false } as const;
export const NATIVE_FLOW_HINT_LINE_HEIGHT = 14;
const styles = createThemedStyles(({ colors }) => ({
  layer: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
  label: { position: "absolute", paddingHorizontal: 2, borderRadius: 2 },
  measureLayer: { position: "absolute", left: 0, right: 0, top: 0, opacity: 0 },
  measureText: { position: "absolute", left: 0, top: 0 },
  active: { backgroundColor: colors.surface.card, zIndex: 1 },
  text: {
    color: colors.text.secondary,
    fontSize: 11,
    lineHeight: 16,
    textAlign: "center",
    writingDirection: "ltr",
  },
  flowText: {
    lineHeight: NATIVE_FLOW_HINT_LINE_HEIGHT,
    includeFontPadding: false,
  },
}));

/** Measure only presented hints against the actual wrapping native row. */
export function createNativeWordWiseGeometry(horizontalInset = 0) {
  return {
    horizontalInset,
    row: null as View | null,
    tokens: new Map<string, Text>(),
    rowWidth: 0,
    listeners: new Set<() => void>(),
    changed() {
      this.listeners.forEach((listener) => listener());
    },
  };
}
export type NativeWordWiseGeometry = ReturnType<
  typeof createNativeWordWiseGeometry
>;

export const nativeWordWiseTokenKey = (
  sentenceIndex: number,
  spanKey: string,
) => `${sentenceIndex}:${spanKey}`;

interface HintRow {
  sentenceIndex: number;
  spans: readonly NativeSentenceTokenSpan[];
  hints: readonly ReadingWordWiseHint[];
}

type HintPlacement = { hint: ReadingWordWiseHint; sentenceIndex: number };

function placementTraceId(
  controller: ReadingWordWiseController | null,
  target: HintPlacement | undefined,
) {
  if (
    !WORDWISE_TRACE_ENABLED ||
    !target ||
    (target.hint.status !== "ready" && target.hint.status !== "unavailable")
  )
    return;
  return controller?.getTraceId(target.hint.key, target.sentenceIndex);
}

function tracePlacement(
  controller: ReadingWordWiseController | null,
  target: HintPlacement | undefined,
  stage: MobileWordWiseTraceStage,
) {
  const id = placementTraceId(controller, target);
  if (id !== undefined) recordWordWisePlacement(id, stage);
}

// A line can contain labels from several sentences. One paragraph layer
// settles their slots together while sentence subscriptions stay local.
export function createNativeWordWiseFlow(horizontalInset: number) {
  const sentences = new Map<number, HintRow>();
  const listeners = new Set<() => void>();
  let snapshot: HintRow[] = [];
  return {
    geometry: createNativeWordWiseGeometry(horizontalInset),
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setSentence(index: number, row?: HintRow) {
      if (row === sentences.get(index)) return;
      if (row) sentences.set(index, row);
      else sentences.delete(index);
      snapshot = [...sentences.values()];
      listeners.forEach((listener) => listener());
    },
  };
}
export type NativeWordWiseFlow = ReturnType<typeof createNativeWordWiseFlow>;

export const NativeFlowWordWiseLayer = memo(function NativeFlowWordWiseLayer({
  flow,
  nodeId,
}: {
  flow: NativeWordWiseFlow;
  nodeId: string;
}) {
  const rows = useSyncExternalStore(flow.subscribe, flow.getSnapshot);
  return rows.length ? (
    <NativeWordWiseLayer
      id={nodeId}
      rows={rows}
      geometry={flow.geometry}
      isFlow
    />
  ) : null;
});

export const NativeWordWiseTips = memo(function NativeWordWiseTips({
  sentence,
  sentenceIndex,
  spans,
  knownWords,
  geometry,
  onGapChange,
  hasReservedGap,
  flow,
  renderFlowTokens,
}: {
  sentence: string;
  sentenceIndex: number;
  spans: readonly NativeSentenceTokenSpan[];
  knownWords?: ReadonlySet<string>;
  geometry: NativeWordWiseGeometry;
  onGapChange: (gap: number) => void;
  hasReservedGap?: boolean;
  flow?: NativeWordWiseFlow;
  renderFlowTokens?: (hintedTerms: ReadonlySet<string>) => ReactElement;
}) {
  const controller = useContext(ReadingWordWiseContext);
  const { terms, collocationTerms } = useMemo(() => {
    const highlighted = new Set<string>();
    const detected = new Set<string>();
    for (const span of spans) {
      if (!span.lookupText) continue;
      if (span.variant === "collocation") detected.add(span.lookupText);
      else if (
        span.variant === "study-word" ||
        span.variant === "study-phrase" ||
        span.variant === "wordbook-phrase" ||
        span.variant === "vocab"
      )
        highlighted.add(span.lookupText);
    }
    return { terms: [...highlighted], collocationTerms: [...detected] };
  }, [spans]);
  const {
    data: { hints },
  } = useReadingWordWiseSentence(
    sentence,
    terms,
    sentenceIndex,
    collocationTerms,
  );
  const visibleHints = useMemo(
    () =>
      hints.filter(
        (hint) =>
          hint.status !== "error" &&
          !knownWords?.has(hint.term) &&
          !knownWords?.has(canonicalizeLexicalText(hint.term)),
      ),
    [hints, knownWords],
  );
  useEffect(() => {
    if (!WORDWISE_TRACE_ENABLED) return;
    for (const hint of hints) {
      if (!visibleHints.includes(hint))
        tracePlacement(
          controller,
          { hint, sentenceIndex },
          "native-known-filter",
        );
    }
  }, [controller, hints, sentenceIndex, visibleHints]);
  const rows = useMemo(
    () =>
      visibleHints.length
        ? [{ sentenceIndex, spans, hints: visibleHints }]
        : [],
    [sentenceIndex, spans, visibleHints],
  );
  const hintedTerms = useMemo(
    () => new Set(visibleHints.map((hint) => hint.term)),
    [visibleHints],
  );
  useLayoutEffect(() => {
    flow?.setSentence(sentenceIndex, rows[0]);
  }, [flow, rows, sentenceIndex]);
  useLayoutEffect(
    () => () => flow?.setSentence(sentenceIndex),
    [flow, sentenceIndex],
  );

  // Adding/removing refs on existing units does not reparent or resize them.
  return flow ? (
    (renderFlowTokens?.(hintedTerms) ?? null)
  ) : (
    <NativeWordWiseLayer
      id={sentenceIndex}
      rows={rows}
      geometry={geometry}
      onGapChange={onGapChange}
      hasReservedGap={hasReservedGap}
    />
  );
});

interface MeasuredAnchor extends WordWiseAnchor {
  hintId: string;
}

function NativeWordWiseLayer({
  id,
  rows,
  geometry,
  isFlow = false,
  hasReservedGap = false,
  onGapChange,
}: {
  id: string | number;
  rows: readonly HintRow[];
  geometry: NativeWordWiseGeometry;
  isFlow?: boolean;
  hasReservedGap?: boolean;
  onGapChange?: (gap: number) => void;
}) {
  const { t } = useI18n();
  const themed = useThemedStyles(styles);
  const controller = useContext(ReadingWordWiseContext);
  const { fontScale, metrics } = useProseMetrics();
  const measuredWidth = useRef(0);
  const [{ anchors, width, measuredFor }, setGeometry] = useState<{
    measuredFor: string | null;
    anchors: MeasuredAnchor[];
    width: number;
  }>({ anchors: [], width: 0, measuredFor: null });
  const [measurements, setMeasurements] = useState<
    Record<string, { key: string; width: number }>
  >({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [expandedHeight, setExpandedHeight] = useState(0);
  const lineHeight = Math.ceil(16 * fontScale);
  const { targets, groups } = useMemo(() => {
    const targets = new Map<string, HintPlacement>();
    const groups: Array<{
      id: string;
      hintId: string;
      term: string;
      keys: string[];
    }> = [];
    for (const { sentenceIndex, spans, hints } of rows) {
      for (const hint of hints) {
        targets.set(`${sentenceIndex}:${hint.term}`, {
          hint,
          sentenceIndex,
        });
      }
      for (const span of spans) {
        if (!span.lookupText || span.hardBreak) continue;
        const hintId = `${sentenceIndex}:${span.lookupText}`;
        if (!targets.has(hintId)) continue;
        const key = nativeWordWiseTokenKey(sentenceIndex, span.key);
        const previous = groups.at(-1);
        if (previous?.hintId === hintId && span.continuesFromPrevious)
          previous.keys.push(key);
        else
          groups.push({ id: key, hintId, term: span.lookupText, keys: [key] });
      }
    }
    return { targets, groups };
  }, [rows]);
  const hasHints = targets.size > 0;
  useEffect(() => {
    if (!hasHints) {
      setActiveId(null);
      setExpandedHeight(0);
    }
  }, [hasHints]);
  const expanded =
    activeId !== null &&
    anchors.some(
      (anchor) => anchor.id === activeId && targets.has(anchor.hintId),
    );
  useLayoutEffect(() => {
    onGapChange?.(
      hasHints && (!hasReservedGap || expanded)
        ? Math.max(12, lineHeight + 3, expanded ? expandedHeight + 3 : 0)
        : 0,
    );
  }, [
    onGapChange,
    hasHints,
    hasReservedGap,
    lineHeight,
    expanded,
    expandedHeight,
  ]);
  useEffect(() => () => onGapChange?.(0), [onGapChange]);

  useLayoutEffect(() => {
    if (WORDWISE_TRACE_ENABLED) {
      for (const [hintId, target] of targets) {
        if (!groups.some((group) => group.hintId === hintId))
          tracePlacement(controller, target, "native-no-span");
      }
    }
    if (!groups.length) return;
    let frame: number | undefined;
    let epoch = 0;
    let disposed = false;
    let retried = false;
    const measure = () => {
      if (!ReadingAnchor && measuredWidth.current !== geometry.rowWidth) {
        measuredWidth.current = geometry.rowWidth;
        // Retain expansion spacing, but don't paint labels over unrelated words.
        setGeometry((p) => (p.measuredFor ? { ...p, measuredFor: null } : p));
      }
      // Row and token layout events arrive as one batch. Read the latest
      // geometry once, without starving the measurement during a long batch.
      epoch++;
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const version = epoch;
        const { row, rowWidth, horizontalInset } = geometry;
        const hasUsableWidth = rowWidth > 2 * horizontalInset;
        if (WORDWISE_TRACE_ENABLED && (!row || !hasUsableWidth)) {
          for (const { hintId } of groups)
            tracePlacement(
              controller,
              targets.get(hintId),
              "native-row-pending",
            );
        }
        if (!row) return;
        // A lightweight paragraph can become interactive without resizing.
        // Its new hint layer won't necessarily receive another row onLayout.
        const measuredRowWidth = new Promise<number>((resolve) =>
          row.measure((_x, _y, width) => resolve(width)),
        );
        const measuredAnchors = Promise.all(
          groups.map(async ({ id, hintId, term, keys }) => {
            if (WORDWISE_TRACE_ENABLED) {
              tracePlacement(
                controller,
                targets.get(hintId),
                keys.some((key) => geometry.tokens.has(key))
                  ? "native-measure-start"
                  : "native-no-token-ref",
              );
            }
            const rects = await Promise.all(
              keys.map(
                (key) =>
                  new Promise<WordWiseRect | null>((resolve) => {
                    const token = geometry.tokens.get(key);
                    if (!token) {
                      resolve(null);
                      return;
                    }
                    token.measureLayout(
                      row,
                      (x, y, width, height) =>
                        resolve(
                          geometry.tokens.get(key) === token &&
                            width > 0 &&
                            height > 0
                            ? { x: x - horizontalInset, y, width, height }
                            : null,
                        ),
                      () => resolve(null),
                    );
                  }),
              ),
            );
            return {
              id,
              hintId,
              term,
              rects: rects.filter(
                (rect): rect is WordWiseRect => rect !== null,
              ),
            };
          }),
        );
        void Promise.all([measuredRowWidth, measuredAnchors]).then(
          ([width, next]) => {
            if (disposed || version !== epoch || geometry.row !== row) return;
            if (
              !retried &&
              (!(width > 2 * horizontalInset) ||
                next.some(
                  ({ rects }, i) => rects.length !== groups[i].keys.length,
                ))
            ) {
              retried = true;
              measure();
              return;
            }
            geometry.rowWidth = Number.isFinite(width) ? width : 0;
            if (WORDWISE_TRACE_ENABLED) {
              for (const { hintId, rects } of next) {
                const valid = rects.some(
                  ({ x, y, width, height }) =>
                    [x, y, width, height].every(Number.isFinite) &&
                    width > 0 &&
                    height > 0,
                );
                tracePlacement(
                  controller,
                  targets.get(hintId),
                  valid ? "native-token-measured" : "native-no-token-rect",
                );
              }
            }
            measuredWidth.current = geometry.rowWidth;
            const nextGeometry = {
              measuredFor: metrics,
              anchors: next,
              width: Math.max(0, geometry.rowWidth - 2 * horizontalInset),
            };
            setGeometry((previous) =>
              JSON.stringify(previous) === JSON.stringify(nextGeometry)
                ? previous
                : nextGeometry,
            );
          },
        );
      });
    };
    geometry.listeners.add(measure);
    measure();
    return () => {
      disposed = true;
      epoch++;
      if (frame !== undefined) cancelAnimationFrame(frame);
      geometry.listeners.delete(measure);
    };
  }, [controller, geometry, groups, targets, metrics]);

  // Keep probe identity and width validity local to its own text and metrics.
  const probes = useMemo(() => {
    return new Map(
      Array.from(targets, ([hintId, target]) => {
        const { hint } = target;
        const text =
          hint.status === "ready"
            ? hint.gloss!
            : hint.status === "unavailable"
              ? "—"
              : "…";
        return [
          hintId,
          {
            ...target,
            text,
            key: JSON.stringify([fontScale, hintId, hint.key, text]),
          },
        ] as const;
      }),
    );
  }, [fontScale, targets]);
  const currentProbes = useRef(probes);
  useLayoutEffect(() => {
    currentProbes.current = probes;
    return () => {
      currentProbes.current = new Map();
    };
  }, [probes]);

  if (!hasHints) return null;
  const usableAnchors =
    measuredFor !== metrics
      ? []
      : anchors.filter(({ hintId }) => {
          const probe = probes.get(hintId);
          return probe && measurements[hintId]?.key === probe.key;
        });
  const probesByAnchor = new Map(
    usableAnchors.map(({ id, hintId }) => [id, probes.get(hintId)!]),
  );
  const layouts = layoutWordWiseHints(
    usableAnchors.map((anchor) => ({
      ...anchor,
      preferredWidth: measurements[anchor.hintId].width + 4,
    })),
    width,
    expanded ? activeId : null,
  );
  const textStyle = [themed.text, isFlow ? themed.flowText : undefined];
  return (
    <ReadingDecoration
      {...nativeOnly}
      measuredWidth={width}
      measuredFontScale={fontScale}
      testID={`wordwise-hints-${id}`}
      pointerEvents="box-none"
      style={[
        themed.layer,
        isFlow && {
          left: geometry.horizontalInset,
          right: geometry.horizontalInset,
        },
      ]}
    >
      {/* Measure outside clipped slots, without adding accessible/pressable text. */}
      <View
        {...nativeOnly}
        pointerEvents="none"
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={themed.measureLayer}
      >
        {Array.from(probes, ([hintId, probe]) => (
          <Text
            {...nativeOnly}
            key={probe.key}
            testID={`wordwise-measure-${probe.sentenceIndex}-${probe.hint.term}`}
            style={[textStyle, themed.measureText]}
            numberOfLines={1}
            onLayout={(event) => {
              if (currentProbes.current.get(hintId)?.key !== probe.key) return;
              // Retain the text probe across reflow, but don't let a queued
              // measurement from the previous row overwrite the new layout.
              // The first probe can arrive before the row has a width.
              if (
                width > 0 &&
                width !== geometry.rowWidth - 2 * geometry.horizontalInset
              )
                return;
              const measuredWidth = Math.ceil(event.nativeEvent.layout.width);
              const valid = Number.isFinite(measuredWidth) && measuredWidth > 0;
              if (WORDWISE_TRACE_ENABLED) {
                tracePlacement(
                  controller,
                  probe,
                  valid ? "native-probe-measured" : "native-probe-invalid",
                );
              }
              if (!valid) return;
              setMeasurements((previous) => {
                if (
                  previous[hintId]?.key === probe.key &&
                  previous[hintId]?.width === measuredWidth
                )
                  return previous;
                return {
                  ...previous,
                  [hintId]: { key: probe.key, width: measuredWidth },
                };
              });
            }}
          >
            {probe.text}
          </Text>
        ))}
      </View>
      {layouts.map((label) => {
        const probe = probesByAnchor.get(label.id)!;
        const { hint, sentenceIndex, text } = probe;
        const traceId = placementTraceId(controller, probe);
        const feedback =
          hint.status === "unavailable"
            ? t("reading:wordWise.unavailable")
            : t("common:status.loading");
        return (
          <Pressable
            {...nativeOnly}
            key={label.id}
            testID={`wordwise-tip-${sentenceIndex}-${label.id}`}
            accessibilityRole="button"
            accessibilityLabel={t("reading:wordWise.annotationLabel", {
              term: hint.term,
              meaning: hint.status === "ready" ? hint.gloss! : feedback,
            })}
            accessibilityState={{ expanded: label.active }}
            onLayout={
              traceId !== undefined
                ? ({ nativeEvent: { layout } }) =>
                    recordWordWisePlacement(
                      traceId,
                      layout.width > 0 && layout.height > 0
                        ? "native-label-layout"
                        : "native-label-zero-size",
                    )
                : undefined
            }
            style={[
              themed.label,
              { left: label.left, top: label.top, width: label.width },
              label.active && themed.active,
            ]}
            onPress={(event) => {
              event.stopPropagation();
              setActiveId(label.active ? null : label.id);
              setExpandedHeight(0);
            }}
          >
            <Text
              {...nativeOnly}
              style={textStyle}
              numberOfLines={label.active ? undefined : 1}
              ellipsizeMode="tail"
              onTextLayout={
                label.active && onGapChange
                  ? (event) =>
                      setExpandedHeight(
                        Math.ceil(
                          event.nativeEvent.lines.reduce(
                            (height, line) =>
                              Math.max(height, line.y + line.height),
                            0,
                          ),
                        ),
                      )
                  : undefined
              }
            >
              {text}
            </Text>
          </Pressable>
        );
      })}
    </ReadingDecoration>
  );
}
