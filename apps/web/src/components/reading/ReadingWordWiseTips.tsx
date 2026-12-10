import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  layoutWordWiseHints,
  useReadingWordWiseSentence,
  type WordWiseAnchor,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

type ParagraphAnchor = WordWiseAnchor & {
  line?: { left: number; right: number };
};

/** Text owns the paragraph layout; this layer paints in its reserved lanes. */
export const ReadingWordWiseTips = memo(function ReadingWordWiseTips({
  sentence,
  terms,
  collocationTerms,
}: {
  sentence: string;
  terms: readonly string[];
  collocationTerms: readonly string[];
}) {
  const { t } = useI18n();
  const layer = useRef<HTMLSpanElement>(null);
  const {
    data: { hints: outcomes },
    actions: { setVisible },
  } = useReadingWordWiseSentence(sentence, terms, undefined, collocationTerms);
  const hints = useMemo(
    () => outcomes.filter((hint) => hint.status !== "error"),
    [outcomes],
  );
  const [geometry, setGeometry] = useState<{
    width: number;
    anchors: ParagraphAnchor[];
  }>({ width: 0, anchors: [] });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hasHints = hints.length > 0;
  useEffect(() => {
    if (!hasHints) {
      setActiveId(null);
      setHoveredId(null);
    }
  }, [hasHints]);

  useEffect(() => {
    const sentenceElement = layer.current?.parentElement;
    if (!sentenceElement || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    );
    observer.observe(sentenceElement);
    return () => {
      observer.disconnect();
      setVisible(false);
    };
  }, [setVisible]);

  useLayoutEffect(() => {
    const annotationLayer = layer.current;
    const sentenceElement = annotationLayer?.parentElement;
    const paragraph = sentenceElement?.closest<HTMLElement>(
      ".reading-wordwise-paragraph",
    );
    if (!annotationLayer || !sentenceElement || !paragraph || !hints.length)
      return;
    let frame: number | undefined;
    const measure = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const origin = paragraph.getBoundingClientRect();
        const x = origin.left + paragraph.clientLeft;
        const y = origin.top + paragraph.clientTop;
        const width = paragraph.clientWidth || origin.width;
        const fragments =
          sentenceElement === paragraph
            ? []
            : [...sentenceElement.getClientRects()];
        const widths = new Map(
          [
            ...annotationLayer.querySelectorAll<HTMLElement>(
              "[data-wordwise-measure]",
            ),
          ].map((node) => [
            node.dataset.wordwiseMeasure!,
            node.getBoundingClientRect().width,
          ]),
        );
        const anchors = [
          ...sentenceElement.querySelectorAll<HTMLElement>("[data-word]"),
        ].flatMap((node, index): ParagraphAnchor[] => {
          const term = node.dataset.word!;
          if (!widths.has(term)) return [];
          const rects = [...node.getClientRects()];
          const bottom = Math.max(...rects.map((rect) => rect.bottom));
          // An inline sentence can share a line with its neighbor. Keep its
          // resting labels in its fragment; only an intentional reveal may
          // overlay the full paragraph width.
          const fragment = fragments.find(
            (rect) => rect.top < bottom && rect.bottom >= bottom - 3,
          );
          return [
            {
              id: String(index),
              term,
              preferredWidth: widths.get(term),
              line: fragment && {
                left: Math.max(0, fragment.left - x),
                right: Math.min(width, fragment.right - x),
              },
              rects: rects.map((rect) => ({
                x: rect.left - x,
                y: rect.top - y,
                width: rect.width,
                height: rect.height,
              })),
            },
          ];
        });
        const next = { width, anchors };
        setGeometry((previous) =>
          JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
        );
      });
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(paragraph);
    annotationLayer
      .querySelectorAll("[data-wordwise-measure]")
      .forEach((node) => observer?.observe(node));
    window.addEventListener("resize", measure);
    document.fonts?.addEventListener("loadingdone", measure);
    measure();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [terms, collocationTerms, hints]);

  const textFor = (term: string) => {
    const hint = hints.find((value) => value.term === term)!;
    return hint.status === "ready"
      ? hint.gloss!
      : hint.status === "unavailable"
        ? "—"
        : "…";
  };
  const layouts = layoutWordWiseHints(
    geometry.anchors.filter((anchor) =>
      hints.some((hint) => hint.term === anchor.term),
    ),
    geometry.width,
    activeId ?? hoveredId,
  );
  return (
    <span
      ref={layer}
      data-wordwise-hints=""
      className="pointer-events-none absolute inset-0 select-none font-sans font-normal"
      style={{ fontSize: "max(10px, .55em)", lineHeight: 1.3, textIndent: 0 }}
      onClick={(event) => event.stopPropagation()}
    >
      {layouts.map((label) => {
        const hint = hints.find((value) => value.term === label.term)!;
        const feedback =
          hint.status === "unavailable"
            ? t("reading:wordWise.unavailable")
            : t("common:status.loading");
        const fullText = hint.status === "ready" ? hint.gloss! : feedback;
        const bounds = label.active
          ? undefined
          : geometry.anchors.find((anchor) => anchor.id === label.id)?.line;
        const width = bounds
          ? Math.max(0, Math.min(label.width, bounds.right - bounds.left))
          : label.width;
        const left = bounds
          ? Math.max(bounds.left, Math.min(label.left, bounds.right - width))
          : label.left;
        return (
          <button
            key={label.id}
            type="button"
            data-wordwise-tip={hint.term}
            lang={hint.status === "ready" ? "en" : undefined}
            dir={hint.status === "ready" ? "ltr" : "auto"}
            aria-label={t("reading:wordWise.annotationLabel", {
              term: hint.term,
              meaning: fullText,
            })}
            aria-expanded={label.id === activeId}
            title={fullText}
            className={`pointer-events-auto absolute rounded-sm px-0.5 text-center text-text-secondary ${label.active ? "z-10 bg-surface-raised" : ""} ${label.id !== activeId ? "overflow-hidden text-ellipsis whitespace-nowrap" : "[overflow-wrap:anywhere]"}`}
            style={{ left, top: label.top, width }}
            // Hover widens the slot; focus or click may wrap over the lane
            // without pushing the text or changing the scroll position.
            onMouseEnter={() => setHoveredId(label.id)}
            onMouseLeave={() => setHoveredId(null)}
            onFocus={() => setActiveId(label.id)}
            onBlur={() => setActiveId(null)}
            onClick={() => setActiveId(label.id)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setActiveId(null);
                setHoveredId(null);
              }
            }}
          >
            {textFor(hint.term)}
          </button>
        );
      })}
      {/* Natural-width probes must not inherit a slot's clipping or expansion. */}
      <span
        aria-hidden="true"
        className="invisible absolute inset-0 overflow-hidden"
      >
        {hints.map((hint) => (
          <span
            key={hint.key}
            data-wordwise-measure={hint.term}
            className="absolute left-0 top-0 w-max whitespace-nowrap px-0.5"
          >
            {textFor(hint.term)}
          </span>
        ))}
      </span>
    </span>
  );
});
