import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  layoutWordWiseHints,
  useReadingWordWiseSentence,
  type WordWiseAnchor,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

/** A measured annotation layer: hints never widen words or rewrap phrases. */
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
  const expandedLabel = useRef<HTMLButtonElement>(null);
  const {
    data: { hints },
    actions: { setVisible, retry },
  } = useReadingWordWiseSentence(sentence, terms, undefined, collocationTerms);
  const [geometry, setGeometry] = useState<{
    width: number;
    fontSize: number;
    anchors: WordWiseAnchor[];
  }>({ width: 0, fontSize: 11, anchors: [] });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [expandedHeight, setExpandedHeight] = useState(0);
  const requestedTerms = hints.map((hint) => hint.term).join("\n");
  const hasHints = hints.length > 0;
  useEffect(() => {
    if (!hasHints) {
      setActiveId(null);
      setHoveredId(null);
      setExpandedHeight(0);
    }
  }, [hasHints]);
  const expanded =
    activeId !== null &&
    geometry.anchors.some(
      (anchor) =>
        anchor.id === activeId &&
        hints.some((hint) => hint.term === anchor.term),
    );

  useEffect(() => {
    const paragraph = layer.current?.parentElement;
    if (!paragraph || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    );
    observer.observe(paragraph);
    return () => {
      observer.disconnect();
      setVisible(false);
    };
  }, [setVisible]);

  useLayoutEffect(() => {
    const paragraph = layer.current?.parentElement;
    if (!paragraph || !hasHints) return;
    const original = {
      display: paragraph.style.display,
      position: paragraph.style.position,
      lineHeight: paragraph.style.lineHeight,
    };
    const style = getComputedStyle(paragraph);
    const fontSize = parseFloat(style.fontSize) || 18;
    const ratio = (parseFloat(style.lineHeight) || fontSize * 1.8) / fontSize;
    // Measured annotations need one block-local coordinate space, not the
    // disjoint fragments of an inline sentence. Restore ordinary prose flow
    // when its hints disappear; do not rerender or regroup the token owners.
    paragraph.style.display = "block";
    paragraph.style.position = "relative";
    // Reserve a real annotation lane, including at large reader/font settings.
    // em preserves the original leading ratio when the font size changes.
    paragraph.style.lineHeight = `calc(${ratio}em + ${Math.max(18, geometry.fontSize * 1.3, expanded ? expandedHeight : 0) * 2}px)`;
    return () => {
      paragraph.style.display = original.display;
      paragraph.style.position = original.position;
      paragraph.style.lineHeight = original.lineHeight;
    };
  }, [hasHints, expanded, expandedHeight, geometry.fontSize]);

  useLayoutEffect(() => {
    const paragraph = layer.current?.parentElement;
    if (!paragraph || !requestedTerms) return;
    let frame: number | undefined;
    let disposed = false;
    const measure = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (disposed) return;
        const wanted = new Set(requestedTerms.split("\n"));
        const origin = paragraph.getBoundingClientRect();
        const widths = new Map(
          [
            ...layer.current!.querySelectorAll<HTMLElement>(
              "[data-wordwise-measure]",
            ),
          ].map((node) => [
            node.dataset.wordwiseMeasure!,
            node.getBoundingClientRect().width,
          ]),
        );
        const anchors = [
          ...paragraph.querySelectorAll<HTMLElement>("[data-word]"),
        ].flatMap((node, index) => {
          const term = node.dataset.word!;
          if (!wanted.has(term)) return [];
          return [
            {
              id: String(index),
              term,
              preferredWidth: widths.get(term),
              rects: [...node.getClientRects()].map((rect) => ({
                x: rect.left - origin.left,
                y: rect.top - origin.top,
                width: rect.width,
                height: rect.height,
              })),
            },
          ];
        });
        const fontSize =
          parseFloat(getComputedStyle(layer.current!).fontSize) || 11;
        const next = { width: origin.width, fontSize, anchors };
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
    layer.current
      ?.querySelectorAll("[data-wordwise-measure]")
      .forEach((node) => observer?.observe(node));
    window.addEventListener("resize", measure);
    document.fonts?.addEventListener("loadingdone", measure);
    measure();
    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [
    requestedTerms,
    terms,
    collocationTerms,
    hints,
    hasHints,
    expanded,
    expandedHeight,
  ]);

  useLayoutEffect(() => {
    const node = expandedLabel.current;
    if (!node) return;
    const measure = () =>
      setExpandedHeight(Math.ceil(node.getBoundingClientRect().height));
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(node);
    measure();
    return () => observer?.disconnect();
  }, [activeId, expanded, hints]);

  const textFor = (term: string) => {
    const hint = hints.find((value) => value.term === term)!;
    return hint.status === "ready"
      ? hint.gloss!
      : hint.status === "error"
        ? t("common:actions.retry")
        : hint.status === "unavailable"
          ? "—"
          : "…";
  };
  const layouts = layoutWordWiseHints(
    geometry.anchors.filter((anchor) =>
      hints.some((hint) => hint.term === anchor.term),
    ),
    geometry.width,
    expanded ? activeId : hoveredId,
  );
  return (
    <span
      ref={layer}
      data-wordwise-hints=""
      className="pointer-events-none absolute inset-0 select-none font-sans font-normal"
      style={{ fontSize: "max(10px, .55em)", lineHeight: 1.3 }}
      onClick={(event) => event.stopPropagation()}
    >
      {layouts.map((label) => {
        const hint = hints.find((value) => value.term === label.term)!;
        const feedback =
          hint.status === "error"
            ? t("reading:wordWise.failed")
            : hint.status === "unavailable"
              ? t("reading:wordWise.unavailable")
              : t("common:status.loading");
        const fullText = hint.status === "ready" ? hint.gloss! : feedback;
        return (
          <button
            key={label.id}
            ref={label.id === activeId ? expandedLabel : undefined}
            type="button"
            data-wordwise-tip={hint.term}
            lang={hint.status === "ready" ? "en" : undefined}
            dir={hint.status === "ready" ? "ltr" : "auto"}
            aria-label={t("reading:wordWise.annotationLabel", {
              term: hint.term,
              meaning: [
                fullText,
                hint.status === "error" ? t("common:actions.retry") : "",
              ]
                .filter(Boolean)
                .join(" "),
            })}
            aria-expanded={label.id === activeId}
            title={fullText}
            className={`pointer-events-auto absolute rounded-sm px-0.5 text-center text-text-secondary ${label.active ? "z-10 bg-surface-raised" : ""} ${label.id !== activeId ? "overflow-hidden text-ellipsis whitespace-nowrap" : ""} ${hint.status === "error" ? "underline" : ""}`}
            style={{ left: label.left, top: label.top, width: label.width }}
            // Hover widens the slot without changing lane height (and moving
            // the target away from the pointer). Focus/click reveals wrapped text.
            onMouseEnter={() => setHoveredId(label.id)}
            onMouseLeave={() => setHoveredId(null)}
            onFocus={() => setActiveId(label.id)}
            onBlur={() => setActiveId(null)}
            onClick={() => {
              if (hint.status === "error") retry?.(hint.key);
              else setActiveId(label.id);
            }}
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
