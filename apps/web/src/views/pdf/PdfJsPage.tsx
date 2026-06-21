import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

import { renderPdfTextLayer, type PdfTextLayerRenderTask } from "./pdfTextLayer";

type PdfRenderTask = {
  promise: Promise<unknown>;
  cancel?: () => void;
};

type PdfTextItem = {
  str?: string;
};

type PdfViewportLike = {
  width: number;
  height: number;
  clone?: (options?: { dontFlip?: boolean }) => PdfViewportLike;
};

type PdfPageProxyLike = {
  getViewport: (options: { scale: number }) => PdfViewportLike;
  render: (options: {
    canvas: HTMLCanvasElement;
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewportLike;
    transform?: [number, number, number, number, number, number];
  }) => PdfRenderTask;
  getTextContent: () => Promise<{ items?: PdfTextItem[] }>;
};

export type PdfDocumentProxyLike = {
  getPage: (pageNumber: number) => Promise<PdfPageProxyLike>;
};

type OverlayRect = {
  id: string;
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  highlighted: boolean;
};

export type PdfHighlightColor = "yellow" | "green" | "blue" | "pink" | "purple";

export type PdfTextSelection = {
  text: string;
  context: string;
  pageIndex: number;
  pageNumber: number;
  menuAnchor: { left: number; top: number };
  rects: Array<{ left: number; top: number; width: number; height: number }>;
};

export type PdfSavedHighlight = {
  id: number;
  text: string;
  color: PdfHighlightColor;
  pageIndex: number;
  rects: Array<{ left: number; top: number; width: number; height: number }>;
};

export type PdfSavedHighlightClick = {
  highlightId: number;
  pageIndex: number;
  menuAnchor: { left: number; top: number };
};

interface PdfJsPageProps {
  pdfDocument: PdfDocumentProxyLike;
  pageNumber: number;
  scale: number;
  studyWords: Set<string>;
  onTextSelection: (selection: PdfTextSelection) => void;
  savedHighlights?: PdfSavedHighlight[];
  onSavedHighlightClick?: (event: PdfSavedHighlightClick) => void;
  onRenderError?: (error: unknown) => void;
}

const normalizeLookupText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const nodeBelongsTo = (node: Node, parent: HTMLElement) =>
  node === parent || parent.contains(node);

const selectionBelongsToTextLayer = (selection: Selection, textLayer: HTMLElement) => {
  if (!selection.rangeCount) return false;
  const range = selection.getRangeAt(0);
  return (
    nodeBelongsTo(range.startContainer, textLayer) &&
    nodeBelongsTo(range.endContainer, textLayer)
  );
};

const eventTargetBelongsToTextLayer = (target: EventTarget | null, textLayer: HTMLElement) =>
  target instanceof Node && nodeBelongsTo(target, textLayer);

const createRangeRects = (
  textLayer: HTMLElement,
  pageElement: HTMLElement,
  studyWords: Set<string>,
): OverlayRect[] => {
  const pageRect = pageElement.getBoundingClientRect();
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
  const rects: OverlayRect[] = [];
  let textNode = walker.nextNode();
  let nodeIndex = 0;

  while (textNode) {
    const text = textNode.textContent || "";
    for (const match of text.matchAll(/\S+/g)) {
      const word = match[0];
      const normalized = normalizeLookupText(word);
      const start = match.index || 0;
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, start + word.length);
      if (typeof range.getClientRects !== "function") {
        range.detach?.();
        continue;
      }
      Array.from(range.getClientRects()).forEach((rect, rectIndex) => {
        if (rect.width <= 0 || rect.height <= 0) return;
        rects.push({
          id: `${nodeIndex}-${start}-${rectIndex}`,
          text: normalized,
          left: rect.left - pageRect.left,
          top: rect.top - pageRect.top,
          width: rect.width,
          height: rect.height,
          highlighted: studyWords.has(normalized),
        });
      });
      range.detach?.();
    }
    textNode = walker.nextNode();
    nodeIndex += 1;
  }

  return rects;
};

const enableTextNodePointerEvents = (textLayer: HTMLElement) => {
  textLayer.querySelectorAll(":scope > span, :scope > br").forEach((node) => {
    node.classList.add("pointer-events-auto");
  });
};

const getSelectionRects = (selection: Selection, pageElement: HTMLElement) => {
  if (!selection.rangeCount) return [];
  const range = selection.getRangeAt(0);
  if (typeof range.getClientRects !== "function") return [];
  const pageRect = pageElement.getBoundingClientRect();
  return Array.from(range.getClientRects())
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({
      left: rect.left - pageRect.left,
      top: rect.top - pageRect.top,
      width: rect.width,
      height: rect.height,
    }));
};

const getSavedHighlightFill = (color: PdfHighlightColor) => {
  switch (color) {
    case "green":
      return "#34d399";
    case "blue":
      return "#60a5fa";
    case "pink":
      return "#f472b6";
    case "purple":
      return "#a78bfa";
    case "yellow":
    default:
      return "#facc15";
  }
};

export function PdfJsPage({
  pdfDocument,
  pageNumber,
  scale,
  studyWords,
  onTextSelection,
  savedHighlights = [],
  onSavedHighlightClick,
  onRenderError,
}: PdfJsPageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const onRenderErrorRef = useRef(onRenderError);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [pageText, setPageText] = useState("");
  const [overlayRects, setOverlayRects] = useState<OverlayRect[]>([]);

  useEffect(() => {
    onRenderErrorRef.current = onRenderError;
  }, [onRenderError]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: PdfRenderTask | null = null;
    let textLayerTask: PdfTextLayerRenderTask | null = null;

    const renderPage = async () => {
      try {
        const page = await pdfDocument.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return;
        const outputScale = Math.max(1, window.devicePixelRatio || 1);
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        setViewportSize({ width: viewport.width, height: viewport.height });
        setOverlayRects([]);

        renderTask = page.render({
          canvas,
          canvasContext: context,
          viewport,
          transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (cancelled) return;

        const textContent = await page.getTextContent();
        if (cancelled) return;
        const nextPageText = (textContent.items || [])
          .map((item) => String(item.str || "").trim())
          .filter(Boolean)
          .join(" ");
        setPageText(nextPageText);

        const textLayer = textLayerRef.current;
        const pageElement = pageRef.current;
        if (!textLayer || !pageElement) return;
        textLayerTask = await renderPdfTextLayer({
          container: textLayer,
          textContentSource: textContent,
          viewport,
        });
        await textLayerTask?.promise;
        if (cancelled) return;
        enableTextNodePointerEvents(textLayer);
        requestAnimationFrame(() => {
          if (!cancelled && textLayerRef.current && pageRef.current) {
            setOverlayRects(createRangeRects(textLayerRef.current, pageRef.current, studyWords));
          }
        });
      } catch (error) {
        if (!cancelled) onRenderErrorRef.current?.(error);
      }
    };

    setPageText("");
    setOverlayRects([]);
    textLayerRef.current?.replaceChildren();
    void renderPage();

    return () => {
      cancelled = true;
      renderTask?.cancel?.();
      textLayerTask?.cancel?.();
    };
  }, [pageNumber, pdfDocument, scale, studyWords]);

  const pageContext = useMemo(() => pageText.trim().replace(/\s+/g, " "), [pageText]);

  const handleSelectionMouseUp = (event: MouseEvent<HTMLDivElement>) => {
    const textLayer = textLayerRef.current;
    const pageElement = pageRef.current;
    if (!textLayer || !pageElement) return;
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !selectionBelongsToTextLayer(selection, textLayer)) return;
    if (!eventTargetBelongsToTextLayer(event.target, textLayer)) {
      selection.removeAllRanges();
      return;
    }
    const selectedText = selection.toString().trim().replace(/\s+/g, " ");
    if (!selectedText) return;
    const rects = getSelectionRects(selection, pageElement);
    if (rects.length === 0) return;
    const top = Math.min(...rects.map((rect) => rect.top));
    const left = rects.reduce((sum, rect) => sum + rect.left + rect.width / 2, 0) / rects.length;
    onTextSelection({
      text: selectedText,
      context: pageContext || selectedText,
      pageIndex: pageNumber - 1,
      pageNumber,
      menuAnchor: { left, top },
      rects,
    });
  };

  return (
    <div
      ref={pageRef}
      onMouseUp={handleSelectionMouseUp}
      className="relative mx-auto bg-white shadow-card"
      style={{
        width: viewportSize.width || undefined,
        height: viewportSize.height || undefined,
      }}
    >
      <canvas
        ref={canvasRef}
        aria-label={`PDF page ${pageNumber} canvas`}
        className="block h-full w-full"
      />
      <div
        ref={textLayerRef}
        className="textLayer lumora-pdf-text-layer pointer-events-none absolute inset-0 overflow-hidden select-text"
        style={{
          width: viewportSize.width || undefined,
          height: viewportSize.height || undefined,
        }}
      />
      <svg
        aria-hidden="true"
        focusable="false"
        className="pointer-events-none absolute inset-0 select-none"
        width={viewportSize.width || undefined}
        height={viewportSize.height || undefined}
        viewBox={`0 0 ${viewportSize.width || 0} ${viewportSize.height || 0}`}
      >
        {overlayRects.map((item) => (
          <rect
            key={item.id}
            data-pdf-highlight-text={item.text}
            data-study-highlight={item.highlighted ? "true" : "false"}
            className={`pointer-events-none ${item.highlighted ? "text-status-warning-fg" : "text-transparent"}`}
            x={item.left}
            y={item.top}
            width={item.width}
            height={item.height}
            rx="2"
            fill="currentColor"
            opacity={item.highlighted ? 0.3 : 0}
          />
        ))}
        {savedHighlights
          .filter((highlight) => highlight.pageIndex === pageNumber - 1)
          .flatMap((highlight) =>
            highlight.rects.map((rect, rectIndex) => (
              <rect
                key={`${highlight.id}-${rectIndex}`}
                data-saved-highlight-id={highlight.id}
                data-saved-highlight-color={highlight.color}
                pointerEvents="auto"
                cursor="pointer"
                onClick={(event) => {
                  event.stopPropagation();
                  onSavedHighlightClick?.({
                    highlightId: highlight.id,
                    pageIndex: highlight.pageIndex,
                    menuAnchor: {
                      left: rect.left * viewportSize.width + (rect.width * viewportSize.width) / 2,
                      top: rect.top * viewportSize.height,
                    },
                  });
                }}
                x={rect.left * viewportSize.width}
                y={rect.top * viewportSize.height}
                width={rect.width * viewportSize.width}
                height={rect.height * viewportSize.height}
                rx="2"
                fill={getSavedHighlightFill(highlight.color)}
                opacity="0.32"
              />
            )),
          )}
      </svg>
    </div>
  );
}
