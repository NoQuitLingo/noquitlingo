import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  layoutWordWiseHints,
  useReadingWordWiseSentence,
  type WordWiseAnchor,
  type WordWiseRect,
} from "@lumoralingo/shared";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import type { NativeSentenceTokenSpan } from "./types";

const nativeOnly = { cssInterop: false } as const;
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
  retry: { color: colors.action.primaryBg, textDecorationLine: "underline" },
}));

/** Measure only hinted tokens, relative to their existing row; never wrap them. */
export function createNativeWordWiseGeometry() {
  return {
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

export const NativeWordWiseTips = memo(function NativeWordWiseTips({
  sentence,
  sentenceIndex,
  spans,
  geometry,
  onGapChange,
  renderInFlow,
}: {
  sentence: string;
  sentenceIndex: number;
  spans: readonly NativeSentenceTokenSpan[];
  geometry: NativeWordWiseGeometry;
  onGapChange: (gap: number) => void;
  // Keep the hint registration mounted while its sentence enters/leaves
  // paragraph flow. Only actual annotation lanes need a standalone row.
  renderInFlow?: (layer: ReactElement | null) => ReactElement;
}) {
  const { t } = useI18n();
  const themed = useThemedStyles(styles);
  const { fontScale, width: windowWidth } = useWindowDimensions();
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
  const [{ anchors, width }, setGeometry] = useState<{
    anchors: WordWiseAnchor[];
    width: number;
  }>({ anchors: [], width: 0 });
  const [measurements, setMeasurements] = useState<
    Record<string, { key: string; width: number }>
  >({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [expandedHeight, setExpandedHeight] = useState(0);
  const lineHeight = Math.ceil(16 * fontScale);
  const requestedTerms = hints.map((hint) => hint.term).join("\n");
  const hasHints = hints.length > 0;
  useEffect(() => {
    if (!hasHints) {
      setActiveId(null);
      setExpandedHeight(0);
    }
  }, [hasHints]);
  const expanded =
    activeId !== null &&
    anchors.some(
      (anchor) =>
        anchor.id === activeId &&
        hints.some((hint) => hint.term === anchor.term),
    );
  useLayoutEffect(() => {
    onGapChange(
      hasHints
        ? Math.max(12, lineHeight + 3, expanded ? expandedHeight + 3 : 0)
        : 0,
    );
  }, [onGapChange, hasHints, lineHeight, expanded, expandedHeight]);
  useEffect(() => () => onGapChange(0), [onGapChange]);

  useLayoutEffect(() => {
    if (!requestedTerms) return;
    let frame: number | undefined;
    let epoch = 0;
    let disposed = false;
    const measure = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      const version = ++epoch;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const wanted = new Set(requestedTerms.split("\n"));
        const groups: Array<{ id: string; term: string; keys: string[] }> = [];
        for (const span of spans) {
          if (
            !span.lookupText ||
            !wanted.has(span.lookupText) ||
            span.hardBreak
          )
            continue;
          const previous = groups.at(-1);
          if (previous?.term === span.lookupText && span.continuesFromPrevious)
            previous.keys.push(span.key);
          else
            groups.push({
              id: span.key,
              term: span.lookupText,
              keys: [span.key],
            });
        }
        const row = geometry.row;
        const width = geometry.width;
        if (!row) return;
        void Promise.all(
          groups.map(async (group) => {
            const rects = await Promise.all(
              group.keys.map(
                (key) =>
                  new Promise<WordWiseRect | null>((resolve) => {
                    const token = geometry.tokens.get(key);
                    if (!token) {
                      resolve(null);
                      return;
                    }
                    token.measureLayout(
                      row,
                      (x, y, width, height) => resolve({ x, y, width, height }),
                      () => resolve(null),
                    );
                  }),
              ),
            );
            return {
              id: group.id,
              term: group.term,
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
  }, [geometry, requestedTerms, spans, fontScale, windowWidth]);

  const textFor = useCallback(
    (term: string) => {
      const hint = hints.find((value) => value.term === term)!;
      return hint.status === "ready"
        ? hint.gloss!
        : hint.status === "error"
          ? t("common:actions.retry")
          : hint.status === "unavailable"
            ? "—"
            : "…";
    },
    [hints, t],
  );
  // A hint's arrival/change must not invalidate every other label in the row.
  // Keep probe identity and width validity local to its own text and metrics.
  const measurementKeys = useMemo(
    () =>
      new Map(
        hints.map((hint) => [
          hint.term,
          JSON.stringify([
            fontScale,
            windowWidth,
            width,
            hint.key,
            textFor(hint.term),
          ]),
        ]),
      ),
    [fontScale, windowWidth, width, hints, textFor],
  );
  const currentMeasurementKeys = useRef(measurementKeys);
  useLayoutEffect(() => {
    currentMeasurementKeys.current = measurementKeys;
    return () => {
      currentMeasurementKeys.current = new Map();
    };
  }, [measurementKeys]);

  if (!hasHints) return renderInFlow?.(null) ?? null;
  const layouts = layoutWordWiseHints(
    anchors
      .filter(
        (anchor) =>
          hints.some((hint) => hint.term === anchor.term) &&
          measurements[anchor.term]?.key === measurementKeys.get(anchor.term),
      )
      .map((anchor) => ({
        ...anchor,
        preferredWidth: measurements[anchor.term].width + 4,
      })),
    width,
    expanded ? activeId : null,
  );
  const layer = (
    <View
      {...nativeOnly}
      testID={`wordwise-hints-${sentenceIndex}`}
      pointerEvents="box-none"
      style={themed.layer}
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
        {hints.map((hint) => (
          <Text
            {...nativeOnly}
            key={measurementKeys.get(hint.term)}
            testID={`wordwise-measure-${sentenceIndex}-${hint.term}`}
            style={[themed.text, themed.measureText]}
            numberOfLines={1}
            onLayout={(event) => {
              const measuredWidth = Math.ceil(event.nativeEvent.layout.width);
              if (
                currentMeasurementKeys.current.get(hint.term) !==
                  measurementKeys.get(hint.term) ||
                !Number.isFinite(measuredWidth) ||
                measuredWidth <= 0
              )
                return;
              setMeasurements((previous) => {
                const key = measurementKeys.get(hint.term)!;
                if (
                  previous[hint.term]?.key === key &&
                  previous[hint.term]?.width === measuredWidth
                )
                  return previous;
                return {
                  ...previous,
                  [hint.term]: { key, width: measuredWidth },
                };
              });
            }}
          >
            {textFor(hint.term)}
          </Text>
        ))}
      </View>
      {layouts.map((label) => {
        const hint = hints.find((value) => value.term === label.term)!;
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
              style={[themed.text, hint.status === "error" && themed.retry]}
              numberOfLines={label.active ? undefined : 1}
              ellipsizeMode="tail"
              onTextLayout={
                label.active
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
              {textFor(hint.term)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
  return renderInFlow?.(layer) ?? layer;
});
