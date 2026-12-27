import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type TouchEvent,
} from "react";
import { useI18n } from "@noquitlingo/i18n/react";

import type { PdfTextPage, PdfTextToken } from "../../api/pdf";
import {
  getPdfHighlightSwatch,
  type PdfHighlightColor,
} from "./pdfHighlightColors";
import {
  renderPdfTextLayer,
  type PdfTextLayerRenderTask,
} from "./pdfTextLayer";

type PdfRenderTask = {
  promise: Promise<unknown>;
  cancel?: () => void;
};

type PdfTextItem = {
  str?: string;
};

type PdfPoint = [number, number];

type PdfViewportLike = {
  width: number;
  height: number;
  rotation?: number;
  userUnit?: number;
  clone?: (options?: { dontFlip?: boolean }) => PdfViewportLike;
  convertToPdfPoint?: (x: number, y: number) => PdfPoint;
  convertToViewportPoint?: (x: number, y: number) => PdfPoint;
};

type PdfPageProxyLike = {
  getViewport: (options: { scale: number }) => PdfViewportLike;
  rotate?: number;
  userUnit?: number;
  view?: number[];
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
  numPages?: number;
  destroy?: () => void | Promise<void>;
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

type PdfSelectionRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};
const TOUCH_SELECTION_MOVE_THRESHOLD = 12;
const TOUCH_SELECTION_STABLE_DELAY_MS = 350;
export const PDF_CANVAS_MAX_PIXELS = 12_000_000;
export const PDF_CANVAS_MAX_DIMENSION = 16_384;

const normalizePageRotation = (rotation: number | undefined) => {
  const normalized = ((Math.round(rotation || 0) % 360) + 360) % 360;
  return (
    normalized === 90 || normalized === 180 || normalized === 270
      ? normalized
      : 0
  ) as 0 | 90 | 180 | 270;
};

export const convertSelectionRectsToPdfQuadPoints = (
  rects: PdfSelectionRect[],
  convertToPdfPoint: (x: number, y: number) => PdfPoint,
): PdfNativeQuadPoint[] =>
  rects.map((rect) => {
    const [x1, y1] = convertToPdfPoint(rect.left, rect.top);
    const [x2, y2] = convertToPdfPoint(rect.left + rect.width, rect.top);
    const [x3, y3] = convertToPdfPoint(rect.left, rect.top + rect.height);
    const [x4, y4] = convertToPdfPoint(
      rect.left + rect.width,
      rect.top + rect.height,
    );
    return { x1, y1, x2, y2, x3, y3, x4, y4 };
  });

export const calculatePdfCanvasOutputScale = (
  viewport: Pick<PdfViewportLike, "width" | "height">,
  devicePixelRatio: number,
) => {
  const width = Number(viewport.width);
  const height = Number(viewport.height);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new RangeError("PDF canvas viewport dimensions are invalid.");
  }
  const desiredScale = Math.max(1, Number(devicePixelRatio) || 1);
  const pixelScale = Math.sqrt(PDF_CANVAS_MAX_PIXELS / (width * height));
  const dimensionScale = Math.min(
    PDF_CANVAS_MAX_DIMENSION / width,
    PDF_CANVAS_MAX_DIMENSION / height,
  );
  const outputScale = Math.min(desiredScale, pixelScale, dimensionScale);
  if (!Number.isFinite(outputScale) || outputScale <= 0) {
    throw new RangeError("PDF canvas viewport exceeds render limits.");
  }
  return outputScale;
};

export type { PdfHighlightColor };

export type PdfNativeQuadPoint = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x3: number;
  y3: number;
  x4: number;
  y4: number;
};

export type PdfTextSelection = {
  // A live DOM Range mutates in place as WebKit moves a selection handle.
  matchesRange?: (range: Range) => boolean;
  text: string;
  context: string;
  pageIndex: number;
  pageNumber: number;
  menuAnchor: { left: number; top: number };
  rects: Array<{ left: number; top: number; width: number; height: number }>;
  viewportWidth?: number;
  viewportHeight?: number;
  pageBox?: "cropBox";
  pageX?: number;
  pageY?: number;
  pageWidth?: number;
  pageHeight?: number;
  pageUserUnit?: number;
  pageRotation?: 0 | 90 | 180 | 270;
  pdfQuadPoints?: PdfNativeQuadPoint[];
  selector?: {
    exact: string;
    prefix?: string | null;
    suffix?: string | null;
    pageTextHash?: string | null;
    startOffset?: number | null;
    endOffset?: number | null;
  };
};

export type PdfSavedHighlight = {
  id: number | string;
  status?: "saved" | "pending" | "conflict" | "restricted";
  text: string;
  color: PdfHighlightColor;
  pageIndex: number;
  rects: Array<{ left: number; top: number; width: number; height: number }>;
  coordinateSpace?: "page_normalized_top_left_v1" | "pdf_user_space_v1" | null;
  pageBox?: "cropBox" | "mediaBox" | null;
  pageX?: number | null;
  pageY?: number | null;
  pageWidth?: number | null;
  pageHeight?: number | null;
  pageUserUnit?: number | null;
  pageRotation?: 0 | 90 | 180 | 270 | null;
  pdfQuadPoints?: PdfNativeQuadPoint[] | null;
};

export type PdfSavedHighlightClick = {
  highlightId: number | string;
  pageIndex: number;
  menuAnchor: { left: number; top: number };
};

export type PdfPageGeometry = {
  viewportWidth: number;
  viewportHeight: number;
  pageX: number;
  pageY: number;
  pageWidth: number;
  pageHeight: number;
  pageUserUnit: number;
  pageRotation: 0 | 90 | 180 | 270;
  convertToPdfPoint?: (x: number, y: number) => PdfPoint;
  convertToViewportPoint?: (x: number, y: number) => PdfPoint;
};

const pdfGeometryValueMatches = (saved: number, current: number) => {
  if (!Number.isFinite(saved) || !Number.isFinite(current)) return false;
  const tolerance = Math.max(
    1e-4,
    Math.max(Math.abs(saved), Math.abs(current)) * 1e-6,
  );
  return Math.abs(saved - current) <= tolerance;
};

export const canReplayPdfNativeGeometry = (
  highlight: PdfSavedHighlight,
  pageGeometry: PdfPageGeometry | null,
) => {
  if (
    highlight.coordinateSpace !== "pdf_user_space_v1" ||
    highlight.pageBox !== "cropBox" ||
    !highlight.pdfQuadPoints?.length ||
    !pageGeometry?.convertToViewportPoint ||
    highlight.pageX == null ||
    highlight.pageY == null ||
    highlight.pageWidth == null ||
    highlight.pageHeight == null ||
    highlight.pageUserUnit == null ||
    highlight.pageRotation == null
  ) {
    return false;
  }
  if (
    !pdfGeometryValueMatches(highlight.pageX, pageGeometry.pageX) ||
    !pdfGeometryValueMatches(highlight.pageY, pageGeometry.pageY) ||
    !pdfGeometryValueMatches(highlight.pageWidth, pageGeometry.pageWidth) ||
    !pdfGeometryValueMatches(highlight.pageHeight, pageGeometry.pageHeight) ||
    !pdfGeometryValueMatches(
      highlight.pageUserUnit,
      pageGeometry.pageUserUnit,
    ) ||
    highlight.pageRotation !== pageGeometry.pageRotation
  ) {
    return false;
  }
  return highlight.pdfQuadPoints.every((quad) =>
    Object.values(quad).every(Number.isFinite),
  );
};

interface PdfJsPageProps {
  pdfDocument: PdfDocumentProxyLike;
  pageNumber: number;
  scale: number;
  studyWords: Set<string>;
  onTextSelection: (selection: PdfTextSelection) => void;
  savedHighlights?: PdfSavedHighlight[];
  activeSelection?: PdfTextSelection | null;
  fallbackTextPage?: PdfTextPage | null;
  onSavedHighlightClick?: (event: PdfSavedHighlightClick) => void;
  onRenderError?: (error: unknown) => void;
  onRenderSuccess?: (hasSelectableText: boolean) => void;
  onCanvasRenderSuccess?: () => void | (() => void);
  onCanvasRenderError?: (error: unknown) => void;
}

const normalizeLookupText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const nodeBelongsTo = (node: Node, parent: HTMLElement) =>
  node === parent || parent.contains(node);

const getPageSelectionRange = (
  selection: Selection,
  textLayer: HTMLElement,
  pageElement: HTMLElement,
): Range | null => {
  if (!selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const startsInText = nodeBelongsTo(range.startContainer, textLayer);
  const endsInText = nodeBelongsTo(range.endContainer, textLayer);
  if (startsInText && endsInText) return range;
  if (!startsInText && !endsInText) return null;

  // WebKit can place a dragged handle in the floating action menu that is
  // laid out over this page but follows its text in the DOM. Save only the
  // intersecting page text. Another page's selection still isn't ours.
  const outside = startsInText ? range.endContainer : range.startContainer;
  const menu = pageElement.nextElementSibling;
  if (
    !nodeBelongsTo(outside, pageElement) &&
    !(menu?.matches("[data-pdf-selection-menu]") && menu.contains(outside))
  )
    return null;
  const pageRange = range.cloneRange();
  if (!startsInText) pageRange.setStart(textLayer, 0);
  if (!endsInText) pageRange.setEnd(textLayer, textLayer.childNodes.length);
  return pageRange;
};

const eventTargetBelongsToTextLayer = (
  target: EventTarget | null,
  textLayer: HTMLElement,
) => target instanceof Node && nodeBelongsTo(target, textLayer);

const clearDomSelection = () => {
  if (typeof window.getSelection !== "function") return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  (selection as (Selection & { empty?: () => void }) | null)?.empty?.();
};

const hasTouchSelectionFallback = () =>
  (typeof navigator !== "undefined" &&
    Number(navigator.maxTouchPoints || 0) > 0) ||
  (typeof window !== "undefined" && "ontouchstart" in window);

const createRangeRects = (
  textLayer: HTMLElement,
  pageElement: HTMLElement,
  studyWords: Set<string>,
): OverlayRect[] => {
  if (studyWords.size === 0) return [];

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
      if (!studyWords.has(normalized)) continue;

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
          highlighted: true,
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

const getPositionedTokenStarts = (source: string, tokens: PdfTextToken[]) => {
  const nonSeparator = /[^\s\p{P}\p{S}]/u;
  const starts: number[] = [];
  let end = 0;
  for (const token of tokens) {
    const text = String(token.text || "");
    if (!token.bbox || !text.trim()) continue;
    const start = source.indexOf(text, end);
    // Never skip missing words to make the positioned tokens fit.
    if (start < 0 || nonSeparator.test(source.slice(end, start))) return null;
    starts.push(start);
    end = start + text.length;
  }
  return nonSeparator.test(source.slice(end)) ? null : starts;
};

const renderStructuredTextLayer = (
  textLayer: HTMLElement,
  textPage: PdfTextPage,
  viewport: PdfViewportLike,
) => {
  textLayer.classList.add("noquitlingo-pdf-structured-text");
  const sourceWidth = Math.max(
    1,
    Number(textPage.coordinate_space?.width ?? viewport.width),
  );
  const sourceHeight = Math.max(
    1,
    Number(textPage.coordinate_space?.height ?? viewport.height),
  );
  const scaleX = viewport.width / sourceWidth;
  const scaleY = viewport.height / sourceHeight;
  const fragment = document.createDocumentFragment();
  type Word = {
    text: string;
    box: NonNullable<PdfTextToken["bbox"]>;
    before: string;
    after: string | null;
  };
  let words: Word[] = [];
  let top = 0;
  let bottom = 0;
  let previousLineBottom = 0;
  let direction: "ltr" | "rtl" | null = null;

  const appendLine = () => {
    if (!words.length) return;
    const line = document.createElement("div");
    const rtl = direction === "rtl";
    const first = words[0]!.box;
    const last = words[words.length - 1]!.box;
    line.dir = rtl ? "rtl" : "ltr";
    // Use block flow between lines and inline flow within a line. WebKit can
    // start an initial long-press range on an earlier line with absolute boxes.
    Object.assign(line.style, {
      marginLeft: `${(rtl ? last.x : first.x) * scaleX}px`,
      marginTop: `${(top - previousLineBottom) * scaleY}px`,
      width: "max-content",
      height: `${(bottom - top) * scaleY}px`,
      flex: "none",
      whiteSpace: "pre",
      fontSize: "0",
      lineHeight: "0",
    });
    const appendSeparator = (separator: string) => {
      // The line boxes supply visual breaks; Range.toString() needs whitespace
      // in the DOM, not another break inside the preformatted line.
      line.append(separator.replace(/\r\n|[\r\n\u2028\u2029]/g, " "));
    };
    let edge = rtl ? first.x + first.width : first.x;
    for (const { text, box, before, after } of words) {
      const element = document.createElement("span");
      element.textContent = text;
      const height = box.height * scaleY;
      const gap = rtl ? edge - box.x - box.width : box.x - edge;
      Object.assign(element.style, {
        position: "relative",
        display: "inline-block",
        verticalAlign: "top",
        marginInlineStart: `${gap * scaleX}px`,
        top: `${(box.y - top) * scaleY}px`,
        width: `${box.width * scaleX}px`,
        height: `${height}px`,
        fontSize: `${Math.max(8, height)}px`,
        lineHeight: `${height}px`,
        userSelect: "text",
        pointerEvents: "auto",
      });
      // Keep separators in the zero-font line, outside the lexical word box.
      if (before) appendSeparator(before);
      line.append(element);
      if (after !== "") appendSeparator(after ?? " ");
      edge = rtl ? box.x : box.x + box.width;
    }
    fragment.append(line);
    previousLineBottom = bottom;
  };

  for (const span of textPage.spans ?? []) {
    const source = String(span.text || "");
    const tokens = span.tokens ?? [];
    const starts = getPositionedTokenStarts(source, tokens);
    let index = 0;
    for (const token of tokens) {
      const box = token.bbox;
      const text = String(token.text || "");
      if (!box || !text.trim()) continue;
      const start = starts?.[index];
      const before =
        index === 0 && start !== undefined ? source.slice(0, start) : "";
      const after =
        start === undefined
          ? null
          : source.slice(start + text.length, starts?.[index + 1]);
      const previousWord = words.at(-1);
      if (
        index === 0 &&
        previousWord &&
        previousWord.after !== null &&
        !/\s$/.test(previousWord.after || previousWord.text) &&
        !/^\s/.test(before || text)
      ) {
        // Match the span boundary in pageTextRef even across visual lines.
        previousWord.after += " ";
      }
      const previous = previousWord?.box;
      const nextBottom = box.y + box.height;
      const overlap = Math.min(bottom, nextBottom) - Math.max(top, box.y);
      const nextDirection = previous && box.x < previous.x ? "rtl" : "ltr";
      if (
        !previous ||
        overlap < Math.min(bottom - top, box.height) / 2 ||
        (direction !== null && direction !== nextDirection)
      ) {
        appendLine();
        words = [];
        top = box.y;
        bottom = nextBottom;
        direction = null;
      } else {
        top = Math.min(top, box.y);
        bottom = Math.max(bottom, nextBottom);
        direction = nextDirection;
      }
      words.push({ text, box, before, after });
      index += 1;
    }
  }
  appendLine();
  textLayer.append(fragment);

  // CSS width positions the next token but does not fit the transparent
  // glyphs. WebKit's handles and the saved PDF quads follow the glyphs.
  // Read all natural advances before writing transforms (one layout pass).
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== "function") return;
  const runs = Array.from(textLayer.querySelectorAll("span"), (word) => {
    range.selectNodeContents(word);
    const width = range.getBoundingClientRect().width;
    return {
      word,
      fit: width > 0 ? word.getBoundingClientRect().width / width : 1,
    };
  });
  for (const { word, fit } of runs) {
    if (fit <= 0 || !Number.isFinite(fit)) continue;
    word.style.transformOrigin =
      word.parentElement?.dir === "rtl" ? "100% 0" : "0 0";
    word.style.transform = `scaleX(${fit})`;
  }
};

const mergeSelectionRects = (rects: PdfSelectionRect[]) => {
  const lines: Array<{
    top: number;
    bottom: number;
    rects: PdfSelectionRect[];
  }> = [];

  rects
    .slice()
    .sort((a, b) => a.top - b.top || a.left - b.left)
    .forEach((rect) => {
      const rectBottom = rect.top + rect.height;
      const line = lines.find((candidate) => {
        const lineHeight = candidate.bottom - candidate.top;
        const overlap =
          Math.min(rectBottom, candidate.bottom) -
          Math.max(rect.top, candidate.top);
        const centerDistance = Math.abs(
          rect.top + rect.height / 2 - (candidate.top + lineHeight / 2),
        );
        return (
          overlap >= Math.min(rect.height, lineHeight) * 0.5 ||
          centerDistance <= Math.max(rect.height, lineHeight) * 0.5
        );
      });

      if (line) {
        line.top = Math.min(line.top, rect.top);
        line.bottom = Math.max(line.bottom, rectBottom);
        line.rects.push(rect);
      } else {
        lines.push({ top: rect.top, bottom: rectBottom, rects: [rect] });
      }
    });

  return lines
    .flatMap((line) => {
      const merged: PdfSelectionRect[] = [];
      line.rects
        .slice()
        .sort((a, b) => a.left - b.left || a.top - b.top)
        .forEach((rect) => {
          const previous = merged[merged.length - 1];
          if (!previous) {
            merged.push({ ...rect });
            return;
          }

          const previousRight = previous.left + previous.width;
          const gap = rect.left - previousRight;
          const mergeGap = Math.max(
            24,
            Math.max(previous.height, rect.height) * 1.5,
          );
          if (gap <= mergeGap) {
            const right = Math.max(previousRight, rect.left + rect.width);
            const top = Math.min(previous.top, rect.top);
            const bottom = Math.max(
              previous.top + previous.height,
              rect.top + rect.height,
            );
            previous.left = Math.min(previous.left, rect.left);
            previous.top = top;
            previous.width = right - previous.left;
            previous.height = bottom - top;
          } else {
            merged.push({ ...rect });
          }
        });
      return merged;
    })
    .sort((a, b) => a.top - b.top || a.left - b.left);
};

const normalizeSelectionContext = (value: string) =>
  value.trim().replace(/\s+/g, " ");

const getNormalizedTextLayerText = (root: Node) => {
  // Range.toString() drops the <br> between PDF.js lines. Keep explicit
  // breaks, but don't insert spaces between inline spans of the same word.
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
    else if (node.nodeName === "BR") text += " ";
  }
  return normalizeSelectionContext(text);
};

const hashNormalizedPageText = (value: string) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a32-utf16:${(hash >>> 0).toString(16).padStart(8, "0")}`;
};

const getSelectionSelectorContext = (
  selectedRange: Range,
  textLayer: HTMLElement,
  exact: string,
  canonicalPageText: string,
) => {
  const prefixRange = document.createRange();
  const suffixRange = document.createRange();
  try {
    prefixRange.selectNodeContents(textLayer);
    prefixRange.setEnd(selectedRange.startContainer, selectedRange.startOffset);
    suffixRange.selectNodeContents(textLayer);
    suffixRange.setStart(selectedRange.endContainer, selectedRange.endOffset);
    const normalizedExact = normalizeSelectionContext(exact);
    const normalizedDomText = getNormalizedTextLayerText(textLayer);
    const normalizedPageText = normalizeSelectionContext(canonicalPageText);
    const normalizedTextBefore = getNormalizedTextLayerText(
      prefixRange.cloneContents(),
    );
    const prefix = normalizedTextBefore.slice(-96);
    const suffix = getNormalizedTextLayerText(
      suffixRange.cloneContents(),
    ).slice(0, 96);
    if (normalizedPageText !== normalizedDomText) {
      return {
        exact: normalizedExact,
        prefix: prefix || null,
        suffix: suffix || null,
        pageTextHash: null,
        startOffset: null,
        endOffset: null,
      };
    }
    const candidateOffsets: number[] = [];
    let candidate = normalizedPageText.indexOf(normalizedExact);
    while (candidate >= 0) {
      candidateOffsets.push(candidate);
      candidate = normalizedPageText.indexOf(normalizedExact, candidate + 1);
    }
    const startOffset = candidateOffsets.reduce<number | null>(
      (closest, offset) =>
        closest === null ||
        Math.abs(offset - normalizedTextBefore.length) <
          Math.abs(closest - normalizedTextBefore.length)
          ? offset
          : closest,
      null,
    );
    const endOffset =
      startOffset === null ? null : startOffset + normalizedExact.length;
    const offsetsVerified =
      startOffset !== null &&
      endOffset !== null &&
      normalizedPageText.slice(startOffset, endOffset) === normalizedExact;
    return {
      exact: normalizedExact,
      prefix: prefix || null,
      suffix: suffix || null,
      pageTextHash: offsetsVerified
        ? hashNormalizedPageText(normalizedPageText)
        : null,
      startOffset: offsetsVerified ? startOffset : null,
      endOffset: offsetsVerified ? endOffset : null,
    };
  } finally {
    prefixRange.detach?.();
    suffixRange.detach?.();
  }
};

const getSelectionRects = (range: Range, pageElement: HTMLElement) => {
  if (typeof range.getClientRects !== "function") return [];
  const pageRect = pageElement.getBoundingClientRect();
  const rects = Array.from(range.getClientRects())
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({
      left: rect.left - pageRect.left,
      top: rect.top - pageRect.top,
      width: rect.width,
      height: rect.height,
    }));
  return mergeSelectionRects(rects);
};

export function PdfJsPage({
  pdfDocument,
  pageNumber,
  scale,
  studyWords,
  onTextSelection,
  savedHighlights = [],
  activeSelection = null,
  fallbackTextPage = null,
  onSavedHighlightClick,
  onRenderError,
  onRenderSuccess,
  onCanvasRenderSuccess,
  onCanvasRenderError,
}: PdfJsPageProps) {
  const { formatter, t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paintedPage = useRef<{
    document: PdfDocumentProxyLike;
    pageNumber: number;
  } | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const structuredLayer = useRef<{
    document: PdfDocumentProxyLike;
    pageNumber: number;
    source: PdfTextPage;
  } | null>(null);
  const onRenderErrorRef = useRef(onRenderError);
  const onRenderSuccessRef = useRef(onRenderSuccess);
  const onCanvasRenderSuccessRef = useRef(onCanvasRenderSuccess);
  const onCanvasRenderErrorRef = useRef(onCanvasRenderError);
  const onSavedHighlightClickRef = useRef(onSavedHighlightClick);
  const touchSelectionRef = useRef<{
    x: number;
    y: number;
    moved: boolean;
    selectionChanged: boolean;
  } | null>(null);
  const touchEndReportTimerRef = useRef<number | null>(null);
  // Size mounted pages in the same commit as their unmounted placeholders.
  // Waiting for getPage() leaves the old canvas holding the previous height.
  const [paint, setPaint] = useState<
    | (PdfPageGeometry & {
        document: PdfDocumentProxyLike;
        pageNumber: number;
        scale: number;
      })
    | null
  >(null);
  // Project both directions of the same transform. A saved quad must
  // follow its glyphs even before PDF.js repaints at the new resolution.
  const pageGeometry = useMemo<PdfPageGeometry | null>(() => {
    if (paint?.document !== pdfDocument || paint.pageNumber !== pageNumber)
      return null;
    if (paint.scale === scale) return paint;
    const ratio = scale / paint.scale;
    const { convertToPdfPoint, convertToViewportPoint } = paint;
    return {
      ...paint,
      viewportWidth: paint.viewportWidth * ratio,
      viewportHeight: paint.viewportHeight * ratio,
      convertToPdfPoint: convertToPdfPoint
        ? (x, y) => convertToPdfPoint(x / ratio, y / ratio)
        : undefined,
      convertToViewportPoint: convertToViewportPoint
        ? (x, y) => {
            const [left, top] = convertToViewportPoint(x, y);
            return [left * ratio, top * ratio];
          }
        : undefined,
    };
  }, [pageNumber, paint, pdfDocument, scale]);
  const viewportSize = {
    width: pageGeometry?.viewportWidth ?? 0,
    height: pageGeometry?.viewportHeight ?? 0,
  };
  const [renderedPage, setRenderedPage] = useState<{
    document: PdfDocumentProxyLike;
    pageNumber: number;
    scale: number;
    page: PdfPageProxyLike;
    viewport: PdfViewportLike;
  } | null>(null);
  // Selection reads the same canonical text as the imperative text-layer DOM,
  // including before React can commit another render after text arrives.
  const pageTextRef = useRef("");
  const [overlayRects, setOverlayRects] = useState<OverlayRect[]>([]);

  useEffect(() => {
    onRenderErrorRef.current = onRenderError;
  }, [onRenderError]);

  useEffect(() => {
    onRenderSuccessRef.current = onRenderSuccess;
  }, [onRenderSuccess]);

  useEffect(() => {
    onCanvasRenderSuccessRef.current = onCanvasRenderSuccess;
    onCanvasRenderErrorRef.current = onCanvasRenderError;
  }, [onCanvasRenderSuccess, onCanvasRenderError]);

  useEffect(() => {
    onSavedHighlightClickRef.current = onSavedHighlightClick;
  }, [onSavedHighlightClick]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: PdfRenderTask | null = null;
    let releasePaint: void | (() => void);
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderPage = async () => {
      let buffer: HTMLCanvasElement | null = null;
      try {
        const page = await pdfDocument.getPage(pageNumber);
        // Adjacent pages can leave the render window between ref detachment
        // and passive cleanup. A retired page is not a failed document.
        if (cancelled || canvasRef.current !== canvas) return;
        const viewport = page.getViewport({ scale });
        const pageRotation = normalizePageRotation(
          page.rotate ?? viewport.rotation,
        );
        const view = page.view;
        const pageView =
          Array.isArray(view) &&
          view.length >= 4 &&
          view.slice(0, 4).every((value) => Number.isFinite(value))
            ? view
            : null;
        const rawUserUnit = Number(page.userUnit ?? viewport.userUnit ?? 1);
        const pageUserUnit =
          Number.isFinite(rawUserUnit) && rawUserUnit > 0 ? rawUserUnit : 1;
        const scaledWidth =
          viewport.width / Math.max(scale * pageUserUnit, Number.EPSILON);
        const scaledHeight =
          viewport.height / Math.max(scale * pageUserUnit, Number.EPSILON);
        const pageX = pageView ? Number(pageView[0]) : 0;
        const pageY = pageView ? Number(pageView[1]) : 0;
        const pageWidth = pageView
          ? Math.abs(pageView[2] - pageView[0])
          : pageRotation === 90 || pageRotation === 270
            ? scaledHeight
            : scaledWidth;
        const pageHeight = pageView
          ? Math.abs(pageView[3] - pageView[1])
          : pageRotation === 90 || pageRotation === 270
            ? scaledWidth
            : scaledHeight;
        // Setting either backing dimension clears the bitmap immediately.
        // On refit, let CSS scale the last complete bitmap with the overlays
        // until PDF.js has finished the replacement. Never reuse another page.
        if (
          paintedPage.current?.document === pdfDocument &&
          paintedPage.current.pageNumber === pageNumber
        ) {
          buffer = document.createElement("canvas");
        } else {
          paintedPage.current = null;
        }
        const target = buffer ?? canvas;
        const context = target.getContext("2d");
        if (!context) throw new Error("PDF canvas unavailable.");
        const outputScale = calculatePdfCanvasOutputScale(
          viewport,
          window.devicePixelRatio,
        );
        target.width = Math.max(1, Math.floor(viewport.width * outputScale));
        target.height = Math.max(1, Math.floor(viewport.height * outputScale));
        setPaint({
          document: pdfDocument,
          pageNumber,
          scale,
          viewportWidth: viewport.width,
          viewportHeight: viewport.height,
          pageX,
          pageY,
          pageWidth,
          pageHeight,
          pageUserUnit,
          pageRotation,
          convertToPdfPoint: viewport.convertToPdfPoint
            ? (x, y) => viewport.convertToPdfPoint!(x, y)
            : undefined,
          convertToViewportPoint: viewport.convertToViewportPoint
            ? (x, y) => viewport.convertToViewportPoint!(x, y)
            : undefined,
        });

        renderTask = page.render({
          canvas: target,
          canvasContext: context,
          viewport,
          transform:
            outputScale !== 1
              ? [outputScale, 0, 0, outputScale, 0, 0]
              : undefined,
        });
        await renderTask.promise;
        if (cancelled || canvasRef.current !== canvas) return;
        if (buffer) {
          const front = canvas.getContext("2d");
          if (!front) throw new Error("PDF canvas unavailable.");
          canvas.width = buffer.width;
          canvas.height = buffer.height;
          front.drawImage(buffer, 0, 0);
        }
        paintedPage.current = { document: pdfDocument, pageNumber };
        releasePaint = onCanvasRenderSuccessRef.current?.();
        setRenderedPage({
          document: pdfDocument,
          pageNumber,
          scale,
          page,
          viewport,
        });
      } catch (error) {
        if (!cancelled && canvasRef.current === canvas)
          (onCanvasRenderErrorRef.current ?? onRenderErrorRef.current)?.(error);
      } finally {
        if (buffer) {
          buffer.width = 0;
          buffer.height = 0;
        }
      }
    };

    setRenderedPage(null);
    void renderPage();

    return () => {
      cancelled = true;
      releasePaint?.();
      renderTask?.cancel?.();
      // Release the backing store promptly on eviction, but leave the
      // previous image on screen while the same canvas is being resized.
      if (canvasRef.current !== canvas) {
        paintedPage.current = null;
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [pageNumber, pdfDocument, scale]);

  // Keep the same selectable nodes on a scale-only change. Replacing them
  // destroys WebKit's live range even when the app retains its selection.
  const sourceWidth = fallbackTextPage?.coordinate_space?.width;
  const sourceHeight = fallbackTextPage?.coordinate_space?.height;
  const textSpace = useMemo(
    () =>
      sourceWidth && sourceHeight && sourceWidth > 0 && sourceHeight > 0
        ? { width: sourceWidth, height: sourceHeight }
        : null,
    [sourceWidth, sourceHeight],
  );

  useEffect(() => {
    let cancelled = false;
    let textLayerTask: PdfTextLayerRenderTask | null = null;
    const layer = structuredLayer.current;
    const reuseText =
      textSpace &&
      layer?.source === fallbackTextPage &&
      layer?.document === pdfDocument &&
      layer.pageNumber === pageNumber;
    setOverlayRects([]);
    if (!reuseText) {
      structuredLayer.current = null;
      pageTextRef.current = "";
      textLayerRef.current?.classList.remove("noquitlingo-pdf-structured-text");
      textLayerRef.current?.replaceChildren();
    }
    // Never apply an old page's text while a new document/page/zoom is painting.
    if (
      !renderedPage ||
      renderedPage.document !== pdfDocument ||
      renderedPage.pageNumber !== pageNumber ||
      renderedPage.scale !== scale
    )
      return;
    const { page, viewport } = renderedPage;

    const renderText = async () => {
      try {
        const textLayer = textLayerRef.current;
        const pageElement = pageRef.current;
        if (!textLayer || !pageElement) return;
        if (fallbackTextPage) {
          const nextPageText = (fallbackTextPage.spans || [])
            .map((span) => String(span.text || "").trim())
            .filter(Boolean)
            .join(" ");
          pageTextRef.current = nextPageText;
          if (!reuseText) {
            renderStructuredTextLayer(
              textLayer,
              fallbackTextPage,
              textSpace ?? viewport,
            );
            structuredLayer.current = {
              document: pdfDocument,
              pageNumber,
              source: fallbackTextPage,
            };
            enableTextNodePointerEvents(textLayer);
          }
          requestAnimationFrame(() => {
            if (!cancelled && textLayerRef.current && pageRef.current) {
              setOverlayRects(
                createRangeRects(
                  textLayerRef.current,
                  pageRef.current,
                  studyWords,
                ),
              );
              onRenderSuccessRef.current?.(nextPageText.length > 0);
            }
          });
          return;
        }

        const textContent = await page.getTextContent();
        if (cancelled) return;
        const nextPageText = (textContent.items || [])
          .map((item) => String(item.str || "").trim())
          .filter(Boolean)
          .join(" ");
        pageTextRef.current = nextPageText;

        textLayerTask = await renderPdfTextLayer({
          container: textLayer,
          textContentSource: textContent,
          viewport,
        });
        if (cancelled) textLayerTask?.cancel?.();
        // Also observe a cancelled task's rejection; retirement can happen
        // while the async text-layer adapter is handing back its task.
        await textLayerTask?.promise;
        if (cancelled) return;
        enableTextNodePointerEvents(textLayer);
        requestAnimationFrame(() => {
          if (!cancelled && textLayerRef.current && pageRef.current) {
            setOverlayRects(
              createRangeRects(
                textLayerRef.current,
                pageRef.current,
                studyWords,
              ),
            );
            onRenderSuccessRef.current?.(nextPageText.length > 0);
          }
        });
      } catch (error) {
        if (!cancelled) onRenderErrorRef.current?.(error);
      }
    };

    void renderText();

    return () => {
      cancelled = true;
      textLayerTask?.cancel?.();
    };
  }, [
    fallbackTextPage,
    textSpace,
    renderedPage,
    pageNumber,
    pdfDocument,
    scale,
    studyWords,
  ]);

  const studyOverlayRects = useMemo(
    () =>
      overlayRects.map((item) => (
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
      )),
    [overlayRects],
  );

  const savedHighlightRects = useMemo(
    () =>
      savedHighlights
        .filter((highlight) => highlight.pageIndex === pageNumber - 1)
        .flatMap((highlight) => {
          const canRenderNativeGeometry = canReplayPdfNativeGeometry(
            highlight,
            pageGeometry,
          );
          if (canRenderNativeGeometry) {
            return (highlight.pdfQuadPoints || []).map((quad, quadIndex) => {
              const convert = pageGeometry!.convertToViewportPoint!;
              const points = [
                convert(quad.x1, quad.y1),
                convert(quad.x2, quad.y2),
                convert(quad.x4, quad.y4),
                convert(quad.x3, quad.y3),
              ];
              const menuAnchor = {
                left: points.reduce((sum, [x]) => sum + x, 0) / points.length,
                top: Math.min(...points.map(([, y]) => y)),
              };
              return (
                <polygon
                  key={`${highlight.id}-native-${quadIndex}`}
                  data-saved-highlight-id={highlight.id}
                  data-saved-highlight-color={highlight.color}
                  data-pdf-coordinate-space="pdf_user_space_v1"
                  pointerEvents="auto"
                  cursor="pointer"
                  onMouseDown={(event) => event.stopPropagation()}
                  onTouchStart={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSavedHighlightClickRef.current?.({
                      highlightId: highlight.id,
                      pageIndex: highlight.pageIndex,
                      menuAnchor,
                    });
                  }}
                  points={points.map(([x, y]) => `${x},${y}`).join(" ")}
                  fill={getPdfHighlightSwatch(highlight.color)}
                  opacity="0.46"
                />
              );
            });
          }
          return highlight.rects.map((rect, rectIndex) => (
            <rect
              key={`${highlight.id}-${rectIndex}`}
              data-saved-highlight-id={highlight.id}
              data-saved-highlight-color={highlight.color}
              data-pdf-coordinate-space="page_normalized_top_left_v1"
              pointerEvents="auto"
              cursor="pointer"
              onMouseDown={(event) => event.stopPropagation()}
              onTouchStart={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onSavedHighlightClickRef.current?.({
                  highlightId: highlight.id,
                  pageIndex: highlight.pageIndex,
                  menuAnchor: {
                    left:
                      rect.left * viewportSize.width +
                      (rect.width * viewportSize.width) / 2,
                    top: rect.top * viewportSize.height,
                  },
                });
              }}
              x={rect.left * viewportSize.width}
              y={rect.top * viewportSize.height}
              width={rect.width * viewportSize.width}
              height={rect.height * viewportSize.height}
              rx="2"
              fill={getPdfHighlightSwatch(highlight.color)}
              opacity="0.46"
            />
          ));
        }),
    [
      pageGeometry,
      pageNumber,
      savedHighlights,
      viewportSize.height,
      viewportSize.width,
    ],
  );

  // While the handles are live, WebKit paints the selection. An SVG of
  // the last reported range would trail a moving handle by one debounce.
  const [liveRange, setLiveRange] = useState(false);
  const reportTextSelection = useCallback(
    (
      target: EventTarget | null,
      options: { clearAfterReport?: boolean } = {},
    ) => {
      const textLayer = textLayerRef.current;
      const pageElement = pageRef.current;
      if (
        !textLayer ||
        !pageElement ||
        typeof window.getSelection !== "function"
      )
        return;
      const selection = window.getSelection();
      const range =
        selection && getPageSelectionRange(selection, textLayer, pageElement);
      if (!range) return;
      if (target && !eventTargetBelongsToTextLayer(target, textLayer)) {
        clearDomSelection();
        return;
      }
      const live =
        options.clearAfterReport === false ? selection?.getRangeAt(0) : null;
      if (live) {
        setLiveRange(true);
        if (activeSelection?.matchesRange?.(live)) return;
      }
      const selectedText = getNormalizedTextLayerText(range.cloneContents());
      if (!selectedText) return;
      const rects = getSelectionRects(range, pageElement);
      if (rects.length === 0) return;
      const top = Math.min(...rects.map((rect) => rect.top));
      const left =
        rects.reduce((sum, rect) => sum + rect.left + rect.width / 2, 0) /
        rects.length;
      const pdfQuadPoints = pageGeometry?.convertToPdfPoint
        ? convertSelectionRectsToPdfQuadPoints(
            rects,
            pageGeometry.convertToPdfPoint,
          )
        : undefined;
      const pageContext = normalizeSelectionContext(pageTextRef.current);
      const { startContainer, startOffset, endContainer, endOffset } =
        live ?? range;
      onTextSelection({
        matchesRange: live
          ? (current) =>
              current.startContainer === startContainer &&
              current.startOffset === startOffset &&
              current.endContainer === endContainer &&
              current.endOffset === endOffset
          : undefined,
        text: selectedText,
        context: pageContext || selectedText,
        pageIndex: pageNumber - 1,
        pageNumber,
        menuAnchor: { left, top },
        rects,
        viewportWidth: pageGeometry?.viewportWidth,
        viewportHeight: pageGeometry?.viewportHeight,
        pageBox: pageGeometry ? "cropBox" : undefined,
        pageX: pageGeometry?.pageX,
        pageY: pageGeometry?.pageY,
        pageWidth: pageGeometry?.pageWidth,
        pageHeight: pageGeometry?.pageHeight,
        pageUserUnit: pageGeometry?.pageUserUnit,
        pageRotation: pageGeometry?.pageRotation,
        pdfQuadPoints,
        selector: getSelectionSelectorContext(
          range,
          textLayer,
          selectedText,
          pageContext,
        ),
      });
      if (options.clearAfterReport !== false) {
        clearDomSelection();
        window.setTimeout(clearDomSelection, 0);
      }
    },
    [activeSelection, onTextSelection, pageGeometry, pageNumber],
  );

  const handleSelectionMouseUp = (event: MouseEvent<HTMLDivElement>) => {
    reportTextSelection(event.target);
  };

  const handleSelectionTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    // iOS may hand the drag to a native handle after touchstart and never
    // send its end to the page. Only an initial press must wait for release.
    if (activeSelection && window.getSelection?.()?.isCollapsed === false) {
      touchSelectionRef.current = null;
      return;
    }
    const touch = event.touches[0];
    touchSelectionRef.current = touch
      ? {
          x: touch.clientX,
          y: touch.clientY,
          moved: false,
          selectionChanged: false,
        }
      : null;
  };

  const handleSelectionTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const start = touchSelectionRef.current;
    const touch = event.touches[0];
    if (!start || !touch) return;
    const distance = Math.hypot(
      touch.clientX - start.x,
      touch.clientY - start.y,
    );
    if (distance > TOUCH_SELECTION_MOVE_THRESHOLD) start.moved = true;
  };

  const finishTouchSelection = useCallback(() => {
    const start = touchSelectionRef.current;
    if (!start) return;
    touchSelectionRef.current = null;
    if (touchEndReportTimerRef.current !== null) {
      window.clearTimeout(touchEndReportTimerRef.current);
      touchEndReportTimerRef.current = null;
    }
    if (start.moved && !start.selectionChanged) {
      clearDomSelection();
      return;
    }
    touchEndReportTimerRef.current = window.setTimeout(() => {
      touchEndReportTimerRef.current = null;
      reportTextSelection(null, { clearAfterReport: false });
    }, 60);
  }, [reportTextSelection]);

  const handleSelectionTouchEnd = () => {
    finishTouchSelection();
  };

  useEffect(() => {
    return () => {
      if (touchEndReportTimerRef.current !== null)
        window.clearTimeout(touchEndReportTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!hasTouchSelectionFallback()) return;
    let selectionTimer: number | null = null;
    const handleSelectionChange = () => {
      if (activeSelection?.matchesRange) {
        const selection = window.getSelection?.();
        setLiveRange(
          Boolean(
            selection &&
            !selection.isCollapsed &&
            textLayerRef.current?.contains(selection.anchorNode),
          ),
        );
      }
      if (selectionTimer !== null) window.clearTimeout(selectionTimer);
      selectionTimer = window.setTimeout(
        () => {
          selectionTimer = null;
          if (touchSelectionRef.current) return;
          reportTextSelection(null, { clearAfterReport: false });
        },
        activeSelection ? 60 : TOUCH_SELECTION_STABLE_DELAY_MS,
      );
      if (touchSelectionRef.current) {
        touchSelectionRef.current.selectionChanged = true;
      }
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("touchend", finishTouchSelection, {
      capture: true,
    });
    document.addEventListener("touchcancel", finishTouchSelection, {
      capture: true,
    });
    document.addEventListener("pointerup", finishTouchSelection, {
      capture: true,
    });
    document.addEventListener("pointercancel", finishTouchSelection, {
      capture: true,
    });
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("touchend", finishTouchSelection, {
        capture: true,
      });
      document.removeEventListener("touchcancel", finishTouchSelection, {
        capture: true,
      });
      document.removeEventListener("pointerup", finishTouchSelection, {
        capture: true,
      });
      document.removeEventListener("pointercancel", finishTouchSelection, {
        capture: true,
      });
      if (selectionTimer !== null) window.clearTimeout(selectionTimer);
    };
  }, [activeSelection, finishTouchSelection, reportTextSelection]);

  // The UI may keep a selection across a display switch. Its original
  // CSS coordinates still belong to the viewport in which it was created.
  const selectionX = activeSelection?.viewportWidth
    ? viewportSize.width / activeSelection.viewportWidth
    : 1;
  const selectionY = activeSelection?.viewportHeight
    ? viewportSize.height / activeSelection.viewportHeight
    : 1;

  return (
    <div
      ref={pageRef}
      onMouseUp={handleSelectionMouseUp}
      onTouchStart={handleSelectionTouchStart}
      onTouchMove={handleSelectionTouchMove}
      onTouchEnd={handleSelectionTouchEnd}
      onContextMenu={(event) => event.preventDefault()}
      className="relative mx-auto select-none overflow-hidden bg-surface-card shadow-card"
      // Keep zero explicit until the first CSS viewport commits. The canvas
      // backing store can already be device-sized while this page is mounted
      // above the reader's current position.
      style={viewportSize}
    >
      <canvas
        ref={canvasRef}
        aria-label={t("content:pdf.pageCanvas", {
          page: formatter.formatNumber(pageNumber),
        })}
        className="block h-full w-full select-none"
        style={{
          WebkitTouchCallout: "none",
          ...viewportSize,
        }}
      />
      <div
        ref={textLayerRef}
        className="textLayer noquitlingo-pdf-text-layer pointer-events-none absolute inset-0 overflow-hidden select-text"
        style={{
          width: textSpace?.width ?? (viewportSize.width || undefined),
          height: textSpace?.height ?? (viewportSize.height || undefined),
          transform: textSpace
            ? `scale(${viewportSize.width / textSpace.width}, ${viewportSize.height / textSpace.height})`
            : undefined,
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
        {studyOverlayRects}
        {activeSelection?.pageIndex === pageNumber - 1 &&
        !(activeSelection.matchesRange && liveRange)
          ? activeSelection.rects.map((rect, rectIndex) => (
              <rect
                key={`active-selection-${rectIndex}`}
                data-active-pdf-selection="true"
                className="pointer-events-none text-action-primary-bg"
                x={rect.left * selectionX}
                y={rect.top * selectionY}
                width={rect.width * selectionX}
                height={rect.height * selectionY}
                rx="2"
                fill="currentColor"
                opacity="0.28"
              />
            ))
          : null}
        {savedHighlightRects}
      </svg>
    </div>
  );
}
