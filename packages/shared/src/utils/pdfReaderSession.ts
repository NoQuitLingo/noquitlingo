import { createCacheScope } from "../clientCache/identity";

/** One native WebView lifetime. Tokens are transport-only, never part of this identity. */
export interface PdfReaderSession {
  readonly version: 1;
  readonly id: string;
  readonly scope: string;
  readonly sourceId: string;
  readonly baseUrl: string;
  readonly displayUntil: number;
}

export function parsePdfReaderSession(
  value: unknown,
  sourceId: string,
): PdfReaderSession | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== 1 ||
    typeof row.id !== "string" ||
    !/^[a-zA-Z0-9_-]{16,128}$/.test(row.id) ||
    row.sourceId !== sourceId ||
    !/^pdf:.+:0$/.test(sourceId) ||
    sourceId.length > 1024 ||
    typeof row.scope !== "string" ||
    row.scope.length > 4096 ||
    typeof row.baseUrl !== "string" ||
    typeof row.displayUntil !== "number" ||
    !Number.isSafeInteger(row.displayUntil) ||
    row.displayUntil <= 0
  )
    return null;
  try {
    const identity: unknown = JSON.parse(row.scope);
    if (
      !Array.isArray(identity) ||
      identity.length !== 2 ||
      identity[0] !== row.baseUrl ||
      typeof identity[1] !== "string" ||
      createCacheScope(row.baseUrl, identity[1]) !== row.scope
    )
      return null;
  } catch {
    return null;
  }
  return Object.freeze({
    version: 1,
    id: row.id,
    scope: row.scope,
    sourceId,
    baseUrl: row.baseUrl,
    displayUntil: row.displayUntil,
  });
}

export function wrapPdfReaderMessage(
  session: PdfReaderSession,
  message: unknown,
): string {
  return JSON.stringify({
    version: 1,
    sessionId: session.id,
    scope: session.scope,
    sourceId: session.sourceId,
    message,
  });
}

export function unwrapPdfReaderMessage(
  value: unknown,
  session: PdfReaderSession,
): unknown {
  try {
    const row = typeof value === "string" ? JSON.parse(value) : value;
    if (
      !row ||
      row.version !== 1 ||
      row.sessionId !== session.id ||
      row.scope !== session.scope ||
      row.sourceId !== session.sourceId
    )
      return null;
    return row.message;
  } catch {
    return null;
  }
}
