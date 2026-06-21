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

  const pdfjs = pdfjsLib as PdfJsWithTextLayer;
  if (typeof pdfjs.renderTextLayer === "function") {
    return pdfjs.renderTextLayer({ container, textContentSource, viewport });
  }

  if (typeof pdfjs.TextLayer === "function") {
    const textLayer = new pdfjs.TextLayer({ container, textContentSource, viewport });
    const promise = textLayer.render();
    return { promise, cancel: textLayer.cancel?.bind(textLayer) };
  }

  return null;
}
