import { createCacheScope } from "../clientCache/identity";

/** One native WebView lifetime. Tokens are transport-only, never part of this identity. */
interface PdfReaderSessionIdentity {
  readonly id: string;
  readonly scope: string;
  readonly sourceId: string;
  readonly baseUrl: string;
}
/** V1 remains the bounded cached-session admission. V2 is issued only by a
 * native host restoring an auth-owned retained binding. It grants local access,
 * not HTTP authority, and is retired by that host's account/runtime lifetime. */
export type PdfReaderSession = PdfReaderSessionIdentity &
  (
    | {
        readonly version: 1;
        readonly displayUntil: number;
        readonly admission?: never;
      }
    | {
        readonly version: 2;
        readonly displayUntil: null;
        readonly admission: "retained-local";
      }
  );
export const pdfReaderSessionDeadline = (
  session: PdfReaderSession,
): number | null => (session.version === 2 ? null : session.displayUntil);
export function isPdfReaderSessionAdmitted(
  session: PdfReaderSession,
  now = Date.now(),
): boolean {
  return session.version === 2
    ? session.admission === "retained-local" && session.displayUntil === null
    : Number.isSafeInteger(session.displayUntil) && session.displayUntil > now;
}

export function parsePdfReaderSession(
  value: unknown,
  sourceId: string,
): PdfReaderSession | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const retained =
    row.version === 2 &&
    row.admission === "retained-local" &&
    row.displayUntil === null;
  const leased =
    row.version === 1 &&
    row.admission === undefined &&
    typeof row.displayUntil === "number" &&
    Number.isSafeInteger(row.displayUntil) &&
    row.displayUntil > 0;
  if (
    (!retained && !leased) ||
    typeof row.id !== "string" ||
    !/^[a-zA-Z0-9_-]{16,128}$/.test(row.id) ||
    row.sourceId !== sourceId ||
    !/^pdf:.+:0$/.test(sourceId) ||
    sourceId.length > 1024 ||
    typeof row.scope !== "string" ||
    row.scope.length > 4096 ||
    typeof row.baseUrl !== "string"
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
  const identity = {
    id: row.id,
    scope: row.scope,
    sourceId,
    baseUrl: row.baseUrl,
  };
  return Object.freeze(
    retained
      ? {
          ...identity,
          version: 2 as const,
          admission: "retained-local" as const,
          displayUntil: null,
        }
      : {
          ...identity,
          version: 1 as const,
          displayUntil: row.displayUntil as number,
        },
  );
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
