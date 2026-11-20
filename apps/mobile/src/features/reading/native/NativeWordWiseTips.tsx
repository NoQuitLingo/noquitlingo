import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  layoutWordWiseHints,
  useReadingWordWiseSentence,
  type ReadingWordWiseHint,
  type WordWiseAnchor,
  type WordWiseRect,
} from "@lumoralingo/shared";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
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
  retry: { color: colors.action.primaryBg, textDecorationLine: "underline" },
}));

/** Measure only presented hints against the actual wrapping native row. */
export function createNativeWordWiseGeometry(horizontalInset = 0) {
  return {
    horizontalInset,
    row: null as View | null,
    tokens: new Map<string, Text>(),
    width: 0,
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
  retry?: (key: string) => void;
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
  geometry,
  onGapChange,
  flow,
  renderFlowTokens,
}: {
  sentence: string;
  sentenceIndex: number;
  spans: readonly NativeSentenceTokenSpan[];
  geometry: NativeWordWiseGeometry;
  onGapChange: (gap: number) => void;
  flow?: NativeWordWiseFlow;
  renderFlowTokens?: (hintedTerms: ReadonlySet<string>) => ReactElement;
}) {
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
    actions: { retry },
  } = useReadingWordWiseSentence(
    sentence,
    terms,
    sentenceIndex,
    collocationTerms,
  );
  const rows = useMemo(
    () => (hints.length ? [{ sentenceIndex, spans, hints, retry }] : []),
    [sentenceIndex, spans, hints, retry],
  );
  const hintedTerms = useMemo(
    () => new Set(hints.map((hint) => hint.term)),
    [hints],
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
  onGapChange,
}: {
  id: string | number;
  rows: readonly HintRow[];
  geometry: NativeWordWiseGeometry;
  isFlow?: boolean;
  onGapChange?: (gap: number) => void;
}) {
  const { t } = useI18n();
  const themed = useThemedStyles(styles);
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const [{ anchors, width }, setGeometry] = useState<{
    anchors: MeasuredAnchor[];
    width: number;
  }>({ anchors: [], width: 0 });
  const [measurements, setMeasurements] = useState<
    Record<string, { key: string; width: number }>
  >({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [expandedHeight, setExpandedHeight] = useState(0);
  const lineHeight = Math.ceil(16 * fontScale);
  const { targets, groups } = useMemo(() => {
    const targets = new Map<
      string,
      {
        hint: ReadingWordWiseHint;
        sentenceIndex: number;
        retry?: HintRow["retry"];
      }
    >();
    const groups: Array<{
      id: string;
      hintId: string;
      term: string;
      keys: string[];
    }> = [];
    for (const { sentenceIndex, spans, hints, retry } of rows) {
      for (const hint of hints) {
        targets.set(`${sentenceIndex}:${hint.term}`, {
          hint,
          sentenceIndex,
          retry,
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
      hasHints
        ? Math.max(12, lineHeight + 3, expanded ? expandedHeight + 3 : 0)
        : 0,
    );
  }, [onGapChange, hasHints, lineHeight, expanded, expandedHeight]);
  useEffect(() => () => onGapChange?.(0), [onGapChange]);

  useLayoutEffect(() => {
    if (!groups.length) return;
    let frame: number | undefined;
    let epoch = 0;
    let disposed = false;
    const measure = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      const version = ++epoch;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const row = geometry.row;
        const width = geometry.width;
        if (!row) return;
        void Promise.all(
          groups.map(async ({ id, hintId, term, keys }) => {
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
                        resolve({
                          x: x - geometry.horizontalInset,
                          y,
                          width,
                          height,
                        }),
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
        ).then((next) => {
          if (disposed || version !== epoch) return;
          const nextGeometry = { anchors: next, width };
          setGeometry((previous) =>
            JSON.stringify(previous) === JSON.stringify(nextGeometry)
              ? previous
              : nextGeometry,
          );
        });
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
  }, [geometry, groups, fontScale, windowWidth]);

  // Keep probe identity and width validity local to its own text and metrics.
  const probes = useMemo(() => {
    return new Map(
      Array.from(targets, ([hintId, target]) => {
        const { hint } = target;
        const text =
          hint.status === "ready"
            ? hint.gloss!
            : hint.status === "error"
              ? t("common:actions.retry")
              : hint.status === "unavailable"
                ? "—"
                : "…";
        return [
          hintId,
          {
            ...target,
            text,
            key: JSON.stringify([
              fontScale,
              windowWidth,
              width,
              hintId,
              hint.key,
              text,
            ]),
          },
        ] as const;
      }),
    );
  }, [fontScale, windowWidth, width, targets, t]);
  const currentProbes = useRef(probes);
  useLayoutEffect(() => {
    currentProbes.current = probes;
    return () => {
      currentProbes.current = new Map();
    };
  }, [probes]);

  if (!hasHints) return null;
  const usableAnchors = anchors.filter(({ hintId }) => {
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
    <View
      {...nativeOnly}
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
        {Array.from(probes, ([hintId, { hint, key, text, sentenceIndex }]) => (
          <Text
            {...nativeOnly}
            key={key}
            testID={`wordwise-measure-${sentenceIndex}-${hint.term}`}
            style={[textStyle, themed.measureText]}
            numberOfLines={1}
            onLayout={(event) => {
              const measuredWidth = Math.ceil(event.nativeEvent.layout.width);
              if (
                currentProbes.current.get(hintId)?.key !== key ||
                !Number.isFinite(measuredWidth) ||
                measuredWidth <= 0
              )
                return;
              setMeasurements((previous) => {
                if (
                  previous[hintId]?.key === key &&
                  previous[hintId]?.width === measuredWidth
                )
                  return previous;
                return { ...previous, [hintId]: { key, width: measuredWidth } };
              });
            }}
          >
            {text}
          </Text>
        ))}
      </View>
      {layouts.map((label) => {
        const { hint, retry, sentenceIndex, text } = probesByAnchor.get(
          label.id,
        )!;
        const feedback =
          hint.status === "error"
            ? t("reading:wordWise.failed")
            : hint.status === "unavailable"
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
              meaning: [
                hint.status === "ready" ? hint.gloss! : feedback,
                hint.status === "error" ? t("common:actions.retry") : "",
              ]
                .filter(Boolean)
                .join(" "),
            })}
            accessibilityState={{ expanded: label.active }}
            style={[
              themed.label,
              { left: label.left, top: label.top, width: label.width },
              label.active && themed.active,
            ]}
            onPress={(event) => {
              event.stopPropagation();
              if (hint.status === "error") retry?.(hint.key);
              else {
                setActiveId(label.active ? null : label.id);
                setExpandedHeight(0);
              }
            }}
          >
            <Text
              {...nativeOnly}
              style={[textStyle, hint.status === "error" && themed.retry]}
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
    </View>
  );
}
