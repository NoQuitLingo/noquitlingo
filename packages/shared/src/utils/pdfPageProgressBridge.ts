import {
  isPdfReaderSessionAdmitted,
  type PdfReaderSession,
} from "./pdfReaderSession";
import {
  PAGE_PROGRESS_PREFIX,
  parsePageBookmark,
  type PageProgressStore,
} from "./pageProgress";

export type PdfProgressHostMessage = {
  type: "PDF_PROGRESS_RESULT";
  requestId: number;
  ok: boolean;
  result?: unknown;
};
export function createPdfPageProgressHost(options: {
  session: PdfReaderSession;
  isCurrent(): boolean;
  now?: () => number;
  store: PageProgressStore;
  postMessage(message: PdfProgressHostMessage): void;
}) {
  let alive = true,
    pending = 0,
    lastId = 0;
  const now = options.now ?? Date.now;
  const allowed = (key: unknown): key is string => {
    if (
      typeof key !== "string" ||
      key.length > 8192 ||
      !key.startsWith(PAGE_PROGRESS_PREFIX)
    )
      return false;
    try {
      const parts = JSON.parse(key.slice(PAGE_PROGRESS_PREFIX.length));
      return (
        Array.isArray(parts) &&
        parts.length === 4 &&
        parts[0] === options.session.scope &&
        parts[1] === "pdf" &&
        parts[2] === options.session.sourceId &&
        typeof parts[3] === "string" &&
        /^sha256:[a-f0-9]{64}$/.test(parts[3])
      );
    } catch {
      return false;
    }
  };
  return {
    handle(input: unknown): boolean {
      if (
        !input ||
        typeof input !== "object" ||
        (input as { type?: unknown }).type !== "PDF_PROGRESS_REQUEST"
      )
        return false;
      const value = input as Record<string, unknown>;
      if (
        !Number.isSafeInteger(value.requestId) ||
        (value.requestId as number) <= lastId
      )
        return true;
      const requestId = value.requestId as number;
      lastId = requestId;
      const current = () =>
        alive &&
        options.isCurrent() &&
        isPdfReaderSessionAdmitted(options.session, now());
      const check = () => {
        if (
          !current() ||
          typeof value.expiresAt !== "number" ||
          value.expiresAt <= now() ||
          value.expiresAt > now() + 2_000
        )
          throw new Error("Retired bookmark request");
      };
      void (async () => {
        if (pending >= 4) throw new Error("Bookmark requests busy");
        pending++;
        try {
          check();
          if (value.operation === "keys")
            return (await options.store.keys()).filter(allowed);
          if (!allowed(value.key)) throw new Error("Foreign bookmark");
          if (value.operation === "read")
            return await options.store.read(value.key);
          if (
            value.operation !== "compareAndSet" ||
            typeof value.next !== "string" ||
            value.next.length > 16_384 ||
            (value.expected !== null &&
              (typeof value.expected !== "string" ||
                value.expected.length > 16_384)) ||
            !parsePageBookmark(value.key, value.next)
          )
            throw new Error("Invalid bookmark operation");
          check();
          return await options.store.compareAndSet(
            value.key,
            value.expected as string | null,
            value.next,
          );
        } finally {
          pending--;
        }
      })().then(
        (result) => {
          if (current())
            options.postMessage({
              type: "PDF_PROGRESS_RESULT",
              requestId,
              ok: true,
              result,
            });
        },
        () => {
          if (current())
            options.postMessage({
              type: "PDF_PROGRESS_RESULT",
              requestId,
              ok: false,
            });
        },
      );
      return true;
    },
    dispose() {
      alive = false;
    },
  };
}
