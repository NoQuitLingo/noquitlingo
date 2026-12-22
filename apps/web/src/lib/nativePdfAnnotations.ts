import {
  assertPdfAnnotationDocument,
  assertPdfAnnotationBridgeKeys,
  isPdfAnnotationClientId,
  isPdfAnnotationId,
  isPdfAnnotationsErrorCode,
  parsePdfAnnotation,
  parsePdfAnnotationInput,
  parsePdfAnnotationBridgeInput,
  parsePdfAnnotationBridgeList,
  parsePdfAnnotationBridgeOptions,
  pdfAnnotationBridgeRecord,
  PDF_ANNOTATION_DEADLINE_MS,
  PDF_ANNOTATION_MAX_MESSAGE_CHARS,
  PDF_ANNOTATION_MAX_PENDING,
  type PdfAnnotationsErrorCode,
  type PdfAnnotationsPort,
} from "@noquitlingo/shared/pdf-annotations";
import {
  isPdfReaderSessionAdmitted,
  pdfReaderSessionDeadline,
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@noquitlingo/shared/pdf-reader";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
  subscribeNativePdfSession,
} from "./nativePdfSession";

/** One client per reader lifetime, held by the caller. Native is the only
 * persistence owner; missing bridge capability is an ordinary storage failure. */
export function createNativePdfAnnotationsPort(
  session: PdfReaderSession,
): PdfAnnotationsPort & { dispose(): void } {
  let serial = 0,
    retired = false;
  let unsubscribeSession = () => {};
  const listeners = new Map<string, Set<() => void>>();
  const pending = new Map<
    number,
    {
      expiresAt: number;
      resolve(value: unknown): void;
      reject(code: PdfAnnotationsErrorCode): void;
      cleanup(): void;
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
  const error = (code: PdfAnnotationsErrorCode) =>
    Object.assign(new Error(code), { code });
  const document = (sourceId: string, revision: string) => {
    assertPdfAnnotationDocument(sourceId, revision);
    if (sourceId !== session.sourceId) throw error("invalid-data");
  };
  const finish = (id: number, code: PdfAnnotationsErrorCode) => {
    const operation = pending.get(id);
    if (!operation) return;
    pending.delete(id);
    operation.cleanup();
    operation.reject(code);
  };
  const dispose = () => {
    if (retired) return;
    retired = true;
    for (const id of pending.keys()) finish(id, "retired");
    listeners.clear();
    window.removeEventListener("message", receive);
    window.removeEventListener("pagehide", dispose);
    unsubscribeSession();
  };
  const receive = (event: MessageEvent) => {
    if (!current()) {
      dispose();
      return;
    }
    try {
      const serialized =
        typeof event.data === "string"
          ? event.data
          : JSON.stringify(event.data);
      if (!serialized || serialized.length > PDF_ANNOTATION_MAX_MESSAGE_CHARS)
        return;
      const payload = unwrapPdfReaderMessage(event.data, session);
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        return;
      const packet = payload as Record<string, unknown>;
      if (packet.type === "PDF_ANNOTATIONS_CHANGED") {
        assertPdfAnnotationBridgeKeys(packet, ["type", "revision"]);
        document(session.sourceId, packet.revision as string);
        listeners.get(packet.revision as string)?.forEach((listener) => {
          try {
            listener();
          } catch {
            /* Observers cannot break message delivery. */
          }
        });
        return;
      }
      if (
        packet.type !== "PDF_ANNOTATIONS_RESULT" ||
        !Number.isSafeInteger(packet.requestId)
      )
        return;
      const requestId = packet.requestId as number,
        operation = pending.get(requestId);
      if (!operation) return;
      if (Date.now() >= operation.expiresAt) {
        finish(requestId, "storage-unavailable");
        return;
      }
      try {
        assertPdfAnnotationBridgeKeys(
          packet,
          packet.ok === true
            ? ["type", "requestId", "ok", "result"]
            : ["type", "requestId", "ok", "code"],
        );
        if (packet.ok !== true && packet.ok !== false)
          throw error("invalid-data");
        if (packet.ok === false) {
          finish(
            requestId,
            isPdfAnnotationsErrorCode(packet.code)
              ? packet.code
              : "invalid-data",
          );
          return;
        }
        pending.delete(requestId);
        operation.cleanup();
        operation.resolve(packet.result);
      } catch {
        finish(requestId, "invalid-data");
      }
    } catch {
      /* Foreign and malformed notifications do not identify a request. */
    }
  };
  unsubscribeSession = subscribeNativePdfSession(() => {
    if (!current()) dispose();
  });
  window.addEventListener("message", receive);
  window.addEventListener("pagehide", dispose);

  const request = <T>(
    fields: Record<string, unknown>,
    parse: (value: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (!current()) {
      dispose();
      return Promise.reject(error("retired"));
    }
    if (signal?.aborted) return Promise.reject(error("retired"));
    if (
      pending.size >= PDF_ANNOTATION_MAX_PENDING ||
      typeof window.ReactNativeWebView?.postMessage !== "function"
    )
      return Promise.reject(error("storage-unavailable"));
    if (!Number.isSafeInteger(serial + 1))
      return Promise.reject(error("restricted"));
    return new Promise<T>((resolve, reject) => {
      const requestId = ++serial;
      const deadline = pdfReaderSessionDeadline(session);
      const requestDeadline = Date.now() + PDF_ANNOTATION_DEADLINE_MS;
      const expiresAt =
        deadline === null
          ? requestDeadline
          : Math.min(requestDeadline, deadline);
      const abort = () => finish(requestId, "retired");
      const timer = setTimeout(
        () => finish(requestId, current() ? "storage-unavailable" : "retired"),
        Math.max(0, expiresAt - Date.now()),
      );
      pending.set(requestId, {
        expiresAt,
        resolve: (value) => {
          if (!current() || signal?.aborted) {
            reject(error("retired"));
            return;
          }
          try {
            resolve(parse(value));
          } catch (failure) {
            const code = (failure as { code?: unknown } | null)?.code;
            reject(
              error(isPdfAnnotationsErrorCode(code) ? code : "invalid-data"),
            );
          }
        },
        reject: (code) => reject(error(code)),
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        if (signal?.aborted) {
          abort();
          return;
        }
        const message = wrapPdfReaderMessage(session, {
          ...fields,
          type: "PDF_ANNOTATIONS_REQUEST",
          requestId,
          expiresAt,
        });
        if (message.length > PDF_ANNOTATION_MAX_MESSAGE_CHARS) {
          finish(requestId, "invalid-data");
          return;
        }
        window.ReactNativeWebView!.postMessage(message);
      } catch {
        finish(requestId, "storage-unavailable");
      }
    });
  };
  return {
    list(sourceId, revision, options = {}) {
      try {
        document(sourceId, revision);
        const row = pdfAnnotationBridgeRecord(options);
        assertPdfAnnotationBridgeKeys(row, [
          "signal",
          "after",
          "localOnly",
          "refresh",
        ]);
        const { signal, ...wireOptions } = options;
        if (signal !== undefined && !(signal instanceof AbortSignal))
          throw error("invalid-data");
        const parsedOptions = parsePdfAnnotationBridgeOptions(wireOptions);
        return request(
          { operation: "list", sourceId, revision, options: parsedOptions },
          (value) => parsePdfAnnotationBridgeList(value, sourceId, revision),
          signal,
        );
      } catch {
        return Promise.reject(error("invalid-data"));
      }
    },
    create(clientId, value) {
      try {
        if (!isPdfAnnotationClientId(clientId)) throw error("invalid-data");
        const input = parsePdfAnnotationBridgeInput(value);
        document(input.source_id, input.document_revision);
        return request(
          { operation: "create", clientId, value: input },
          (value) => {
            const annotation = parsePdfAnnotation(value);
            document(annotation.source_id, annotation.document_revision!);
            if (
              annotation.document_revision !== input.document_revision ||
              annotation.client_id !== clientId ||
              JSON.stringify(parsePdfAnnotationInput(annotation)) !==
                JSON.stringify(input)
            )
              throw error("invalid-data");
            return annotation;
          },
        );
      } catch {
        return Promise.reject(error("invalid-data"));
      }
    },
    remove(sourceId, revision, id) {
      try {
        document(sourceId, revision);
        if (!isPdfAnnotationId(id)) throw error("invalid-data");
        return request(
          { operation: "delete", sourceId, revision, id },
          (value) => {
            if (value !== null) throw error("invalid-data");
          },
        );
      } catch {
        return Promise.reject(error("invalid-data"));
      }
    },
    subscribe(sourceId, revision, listener) {
      try {
        document(sourceId, revision);
      } catch {
        throw error("invalid-data");
      }
      if (!current()) {
        dispose();
        throw error("retired");
      }
      const observers = listeners.get(revision) ?? new Set<() => void>();
      listeners.set(revision, observers);
      observers.add(listener);
      return () => {
        observers.delete(listener);
        if (!observers.size) listeners.delete(revision);
      };
    },
    dispose,
  };
}
