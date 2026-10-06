import {
  isPdfReaderSessionAdmitted,
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
  type PageProgressStore,
  type PdfProgressHostMessage,
} from "@lumoralingo/shared/pdf-reader";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
  subscribeNativePdfSession,
} from "./nativePdfSession";

/** Session-bound business storage. Never fall back to a WebView-owned database. */
export function createNativePdfProgressStore(
  session: PdfReaderSession,
): PageProgressStore & { dispose(): void } {
  let serial = 0,
    retired = false;
  const pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const current = () => {
    const active = getNativePdfSession();
    return (
      !retired &&
      isNativePdfSessionActive() &&
      isPdfReaderSessionAdmitted(session) &&
      active?.id === session.id &&
      active.scope === session.scope &&
      active.sourceId === session.sourceId &&
      active.baseUrl === session.baseUrl &&
      active.version === session.version &&
      active.displayUntil === session.displayUntil
    );
  };
  const unavailable = () => new Error("Native bookmark storage unavailable");
  const receive = (event: MessageEvent) => {
    if (
      !current() ||
      (typeof event.data === "string" && event.data.length > 65_536)
    )
      return;
    const packet = unwrapPdfReaderMessage(
      event.data,
      session,
    ) as PdfProgressHostMessage | null;
    if (packet?.type !== "PDF_PROGRESS_RESULT") return;
    const operation = pending.get(packet.requestId);
    if (!operation) return;
    pending.delete(packet.requestId);
    clearTimeout(operation.timer);
    if (packet.ok) operation.resolve(packet.result);
    else operation.reject();
  };
  const dispose = () => {
    retired = true;
    pending.forEach((operation) => {
      clearTimeout(operation.timer);
      operation.reject();
    });
    pending.clear();
    window.removeEventListener("message", receive);
    window.removeEventListener("pagehide", dispose);
    unsubscribe();
  };
  const unsubscribe = subscribeNativePdfSession(() => {
    if (!current()) dispose();
  });
  window.addEventListener("message", receive);
  window.addEventListener("pagehide", dispose);
  const request = <T>(fields: Record<string, unknown>): Promise<T> => {
    if (!current() || pending.size >= 4 || !window.ReactNativeWebView)
      return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const requestId = ++serial;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(unavailable());
      }, 1_500);
      pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject: () => reject(unavailable()),
        timer,
      });
      try {
        window.ReactNativeWebView!.postMessage(
          wrapPdfReaderMessage(session, {
            ...fields,
            type: "PDF_PROGRESS_REQUEST",
            requestId,
            expiresAt: Date.now() + 1_500,
          }),
        );
      } catch {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(unavailable());
      }
    });
  };
  return {
    read: (key) => request({ operation: "read", key }),
    compareAndSet: (key, expected, next) =>
      request({ operation: "compareAndSet", key, expected, next }),
    keys: () => request({ operation: "keys" }),
    dispose,
  };
}
