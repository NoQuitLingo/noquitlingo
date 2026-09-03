import * as pdfjsLib from "pdfjs-dist";

export type PdfTextLayerViewport = {
  width: number;
  height: number;
  clone?: (options?: { dontFlip?: boolean }) => PdfTextLayerViewport;
};

export type PdfTextLayerRenderTask = {
  promise?: Promise<unknown>;
  cancel?: () => void;
};

type PdfJsWithTextLayer = typeof pdfjsLib & {
  renderTextLayer?: (options: {
    container: HTMLElement;
    textContentSource: unknown;
    viewport: PdfTextLayerViewport;
  }) => PdfTextLayerRenderTask;
  TextLayer?: new (options: {
    container: HTMLElement;
    textContentSource: unknown;
    viewport: PdfTextLayerViewport;
  }) => { render: () => Promise<unknown>; cancel?: () => void };
};

type FallbackTextItem = {
  str?: string;
  width?: number;
  height?: number;
  transform?: number[];
};

const getFallbackItems = (textContentSource: unknown): FallbackTextItem[] => {
  if (
    typeof textContentSource !== "object" ||
    textContentSource === null ||
    !("items" in textContentSource)
  ) {
    return [];
  }

  const items = (textContentSource as { items?: unknown }).items;
  return Array.isArray(items) ? (items as FallbackTextItem[]) : [];
};

const renderFallbackTextLayer = ({
  container,
  textContentSource,
  viewport,
}: {
  container: HTMLElement;
  textContentSource: unknown;
  viewport: PdfTextLayerViewport;
}) => {
  const items = getFallbackItems(textContentSource);
  if (container.childNodes.length > 0) return;

  const fragment = document.createDocumentFragment();
  items.forEach((item) => {
    const text = String(item.str || "");
    if (!text.trim()) return;

    const span = document.createElement("span");
    span.textContent = text + " ";
    span.style.position = "absolute";
    span.style.whiteSpace = "pre";
    span.style.userSelect = "text";
    span.style.pointerEvents = "auto";

    const transform = Array.isArray(item.transform) ? item.transform : null;
    const left = Number(transform?.[4] ?? 0);
    const rawY = Number(transform?.[5] ?? 0);
    const fallbackHeight = Math.abs(Number(transform?.[3] ?? 12)) || 12;
    const height = Number(item.height ?? fallbackHeight);
    const width = Number(item.width ?? 0);
    const top = Math.max(0, viewport.height - rawY - height);

    span.style.left = `${Number.isFinite(left) ? left : 0}px`;
    span.style.top = `${Number.isFinite(top) ? top : 0}px`;
    if (Number.isFinite(width) && width > 0) span.style.width = `${width}px`;
    span.style.height = `${Number.isFinite(height) && height > 0 ? height : 12}px`;
    span.style.fontSize = `${Number.isFinite(height) && height > 0 ? height : 12}px`;
    span.style.lineHeight = `${Number.isFinite(height) && height > 0 ? height : 12}px`;
    fragment.append(span);
  });

  container.append(fragment);
};

const shouldUseFallbackOnlyTextLayer = () => {
  if (typeof navigator === "undefined") return false;
  return (
    /Android/i.test(navigator.userAgent) && /; wv\)/i.test(navigator.userAgent)
  );
};

const withFallback = (
  task: PdfTextLayerRenderTask,
  options: {
    container: HTMLElement;
    textContentSource: unknown;
    viewport: PdfTextLayerViewport;
  },
): PdfTextLayerRenderTask => {
  const frameId = window.requestAnimationFrame(() => {
    renderFallbackTextLayer(options);
  });

  return {
    ...task,
    cancel: () => {
      window.cancelAnimationFrame(frameId);
      task.cancel?.();
    },
    promise: Promise.resolve(task.promise).then((value) => {
      window.cancelAnimationFrame(frameId);
      renderFallbackTextLayer(options);
      return value;
    }),
  };
};

export async function renderPdfTextLayer({
  container,
  textContentSource,
  viewport,
}: {
  container: HTMLElement;
  textContentSource: unknown;
  viewport: PdfTextLayerViewport;
}): Promise<PdfTextLayerRenderTask | null> {
  container.replaceChildren();
  container.classList.add("textLayer");

  if (shouldUseFallbackOnlyTextLayer()) {
    renderFallbackTextLayer({ container, textContentSource, viewport });
    return null;
  }

  const pdfjs = pdfjsLib as PdfJsWithTextLayer;
  if (typeof pdfjs.renderTextLayer === "function") {
    return withFallback(
      pdfjs.renderTextLayer({ container, textContentSource, viewport }),
      { container, textContentSource, viewport },
    );
  }

  if (typeof pdfjs.TextLayer === "function") {
    const textLayer = new pdfjs.TextLayer({
      container,
      textContentSource,
      viewport,
    });
    const promise = textLayer.render();
    return withFallback(
      { promise, cancel: textLayer.cancel?.bind(textLayer) },
      { container, textContentSource, viewport },
    );
  }

  renderFallbackTextLayer({ container, textContentSource, viewport });
  return null;
}
