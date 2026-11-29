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
import { reportWebActionFailure } from "../utils/actionFailureReporting";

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
      reject(cause: "rejected" | "retired"): void;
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
  const unavailable = (
    cause: "rejected" | "retired" | "timeout" | "transport",
  ) =>
    Object.assign(new Error("Native bookmark storage unavailable"), {
      code: `pdf_bookmark_${cause}`,
    });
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
    else operation.reject("rejected");
  };
  const dispose = () => {
    retired = true;
    pending.forEach((operation) => {
      clearTimeout(operation.timer);
      operation.reject("retired");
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
  const request = <T>(fields: {
    operation: "read" | "compareAndSet" | "keys";
    key?: string;
    expected?: string | null;
    next?: string | null;
  }): Promise<T> => {
    if (!current()) return Promise.reject(unavailable("retired"));
    if (pending.size >= 4 || !window.ReactNativeWebView)
      return Promise.reject(unavailable("transport"));
    return new Promise((resolve, reject) => {
      const requestId = ++serial;
      const fail = (cause: Parameters<typeof unavailable>[0]) => {
        const failure = unavailable(cause);
        if (cause !== "retired")
          reportWebActionFailure(failure, {
            operation: `pdf.bookmark.${fields.operation}`,
            severity: "warning",
          });
        reject(failure);
      };
      const timer = setTimeout(() => {
        pending.delete(requestId);
        fail("timeout");
      }, 1_500);
      pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject: fail,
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
        fail("transport");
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
