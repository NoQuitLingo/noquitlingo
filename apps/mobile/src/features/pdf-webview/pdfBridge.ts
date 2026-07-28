export type PdfBridgeRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type PdfReaderBridgeMessage =
  | {
      type: "PDF_READY";
      sourceId: string;
      title?: string;
      pageCount: number;
      annotationCount?: number;
    }
  | { type: "PAGE_CHANGED"; sourceId: string; pageIndex: number }
  | {
      type: "PDF_DIAGNOSTICS";
      sourceId: string;
      mode: "learning" | "read-only";
      capabilities: Record<string, unknown>;
    }
  | {
      type: "TEXT_SELECTED";
      sourceId: string;
      text: string;
      pageIndex: number;
      rects: PdfBridgeRect[];
    }
  | {
      type: "WORD_TAPPED";
      sourceId: string;
      text: string;
      pageIndex: number;
      context?: string;
    }
  | {
      type: "HIGHLIGHT_CREATED";
      annotation: { source_id: string; id: number; text?: string };
    }
  | { type: "HIGHLIGHT_DELETED"; annotationId: number }
  | { type: "PDF_ERROR"; sourceId: string; message?: string };

export type NativePdfReaderMessage =
  | { type: "SET_AUTH"; accessToken: string | null; baseUrl: string }
  | { type: "GO_TO_PAGE"; pageIndex: number }
  | { type: "REFRESH_ANNOTATIONS" }
  | { type: "SET_THEME"; colorScheme: "light" | "dark" };

export type PdfLookupRequest = {
  lookupText: string;
  contextText: string;
  sourceType: "pdf";
  sourceId: string;
  pageIndex: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isRect = (value: unknown): value is PdfBridgeRect =>
  isRecord(value) &&
  isFiniteNumber(value.left) &&
  isFiniteNumber(value.top) &&
  isFiniteNumber(value.width) &&
  isFiniteNumber(value.height);

const parseJson = (value: string) => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

export const isAllowedPdfReaderUrl = (
  url: string,
  expectedReaderUrl: string,
) => {
  try {
    const current = new URL(url);
    const expected = new URL(expectedReaderUrl);
    return (
      current.origin === expected.origin &&
      current.pathname === expected.pathname
    );
  } catch {
    return false;
  }
};

export const parsePdfReaderBridgeMessage = (
  value: string,
  expectedSourceId: string,
): PdfReaderBridgeMessage | null => {
  const parsed = parseJson(value);
  if (!isRecord(parsed) || typeof parsed.type !== "string") return null;

  switch (parsed.type) {
    case "PDF_READY":
      if (
        parsed.sourceId !== expectedSourceId ||
        !isFiniteNumber(parsed.pageCount)
      )
        return null;
      return {
        type: "PDF_READY",
        sourceId: expectedSourceId,
        title: typeof parsed.title === "string" ? parsed.title : undefined,
        pageCount: parsed.pageCount,
        annotationCount: isFiniteNumber(parsed.annotationCount)
          ? parsed.annotationCount
          : undefined,
      };
    case "PAGE_CHANGED":
      if (
        parsed.sourceId !== expectedSourceId ||
        !isFiniteNumber(parsed.pageIndex)
      )
        return null;
      return {
        type: "PAGE_CHANGED",
        sourceId: expectedSourceId,
        pageIndex: parsed.pageIndex,
      };
    case "PDF_DIAGNOSTICS":
      if (
        parsed.sourceId !== expectedSourceId ||
        (parsed.mode !== "learning" && parsed.mode !== "read-only") ||
        !isRecord(parsed.capabilities)
      )
        return null;
      return {
        type: "PDF_DIAGNOSTICS",
        sourceId: expectedSourceId,
        mode: parsed.mode,
        capabilities: parsed.capabilities,
      };
    case "TEXT_SELECTED":
      if (
        parsed.sourceId !== expectedSourceId ||
        typeof parsed.text !== "string" ||
        !isFiniteNumber(parsed.pageIndex)
      )
        return null;
      if (!Array.isArray(parsed.rects) || !parsed.rects.every(isRect))
        return null;
      return {
        type: "TEXT_SELECTED",
        sourceId: expectedSourceId,
        text: parsed.text,
        pageIndex: parsed.pageIndex,
        rects: parsed.rects,
      };
    case "WORD_TAPPED":
      if (
        parsed.sourceId !== expectedSourceId ||
        typeof parsed.text !== "string" ||
        !isFiniteNumber(parsed.pageIndex)
      )
        return null;
      return {
        type: "WORD_TAPPED",
        sourceId: expectedSourceId,
        text: parsed.text,
        pageIndex: parsed.pageIndex,
        context:
          typeof parsed.context === "string" ? parsed.context : undefined,
      };
    case "HIGHLIGHT_CREATED":
      if (
        !isRecord(parsed.annotation) ||
        parsed.annotation.source_id !== expectedSourceId ||
        !isFiniteNumber(parsed.annotation.id)
      )
        return null;
      return {
        type: "HIGHLIGHT_CREATED",
        annotation: {
          source_id: expectedSourceId,
          id: parsed.annotation.id,
          text:
            typeof parsed.annotation.text === "string"
              ? parsed.annotation.text
              : undefined,
        },
      };
    case "HIGHLIGHT_DELETED":
      return isFiniteNumber(parsed.annotationId)
        ? { type: "HIGHLIGHT_DELETED", annotationId: parsed.annotationId }
        : null;
    case "PDF_ERROR":
      if (parsed.sourceId !== expectedSourceId) return null;
      return {
        type: "PDF_ERROR",
        sourceId: expectedSourceId,
        message:
          typeof parsed.message === "string" ? parsed.message : undefined,
      };
    default:
      return null;
  }
};

export const buildNativePdfReaderScript = (message: NativePdfReaderMessage) => `
  (function () {
    window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(JSON.stringify(message))} }));
  })();
  true;
`;

export const buildPdfLookupRequest = (
  message: PdfReaderBridgeMessage,
): PdfLookupRequest | null => {
  if (message.type !== "WORD_TAPPED") {
    return null;
  }

  const lookupText = message.text.trim();
  if (!lookupText) return null;

  return {
    lookupText,
    contextText: message.context?.trim() ? message.context.trim() : lookupText,
    sourceType: "pdf",
    sourceId: message.sourceId,
    pageIndex: Math.max(0, Math.floor(message.pageIndex)),
  };
};
