import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authService, runWithRequestDeadline } from "@lumoralingo/api";
import { message, type MessageDescriptor } from "@lumoralingo/i18n";
import {
  createContentAnnotation,
  deleteContentAnnotation,
  getContentAnnotations,
  subscribeContentAnnotations,
  type ContentAnnotation,
  type CreateContentAnnotationPayload,
  type PdfAnnotationId,
} from "../../api/contentAnnotations";
import { getWebClientCache } from "../../lib/webClientCache";

export type AnnotationIssue = "conflict" | "restricted";
export function annotationFailureMessage(
  error: unknown,
  fallback: MessageDescriptor,
): MessageDescriptor {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "conflict") return message("content:pdf.highlightConflict");
  if (code === "restricted") return message("content:pdf.highlightRestricted");
  if (code === "capacity") return message("content:pdf.highlightCapacity");
  return fallback;
}
export const annotationRequestRetired = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === "retired";

/** UI observation only. The selected native/Desktop/browser port owns every
 * durable change; action replies never overwrite a newer local projection. */
export function usePdfAnnotationState(
  sourceId: string | null,
  revision: string | null | undefined,
) {
  const cache = getWebClientCache();
  const admission = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        cache.subscribe((change) => {
          if (change.kind === "scope") listener();
        }),
      [cache],
    ),
    useCallback(() => cache.getAdmission(), [cache]),
  );
  type Activation = {
    sourceId: string;
    revision: string;
    admission: typeof admission;
    guard(): boolean;
    alive: boolean;
  };
  const active = useRef<Activation | null>(null);
  const observation = useRef(0);
  const requests = useRef(new Set<AbortController>());
  const [snapshot, setSnapshot] = useState<{
    owner: Activation | null;
    items: ContentAnnotation[];
    issue?: AnnotationIssue;
    error?: MessageDescriptor;
  }>({ owner: null, items: [] });
  const current = useCallback(
    (owner: Activation | null): owner is Activation =>
      Boolean(
        owner?.alive &&
        owner === active.current &&
        owner.guard() &&
        cache.getAdmission() === owner.admission,
      ),
    [cache],
  );
  const reportFailure = useCallback(
    (owner: Activation, error: unknown, fallback: MessageDescriptor) => {
      if (!current(owner) || annotationRequestRetired(error)) return;
      const code = (error as { code?: unknown } | null)?.code;
      setSnapshot((previous) => ({
        ...(previous.owner === owner ? previous : { items: [] }),
        owner,
        ...(code === "conflict" || code === "restricted"
          ? { issue: code }
          : {}),
        error: annotationFailureMessage(error, fallback),
      }));
    },
    [current],
  );
  const retireReads = useCallback(() => {
    observation.current++;
    requests.current.forEach((request) => request.abort());
    requests.current.clear();
  }, []);
  const read = useCallback(
    async (owner: Activation, localOnly: boolean, refresh = false) => {
      if (!current(owner)) return;
      const version = ++observation.current,
        controller = new AbortController();
      requests.current.add(controller);
      try {
        const result = await runWithRequestDeadline(
          (signal) =>
            getContentAnnotations("pdf", owner.sourceId, owner.revision, {
              signal,
              localOnly,
              ...(refresh ? { refresh: true } : {}),
            }),
          15_000,
          controller.signal,
        );
        if (current(owner) && observation.current === version)
          setSnapshot({ owner, items: result.items, issue: result.issue });
      } catch (error) {
        if (
          !current(owner) ||
          observation.current !== version ||
          controller.signal.aborted ||
          annotationRequestRetired(error)
        )
          return;
        setSnapshot((previous) => ({
          ...(previous.owner === owner ? previous : { items: [] }),
          owner,
          error: annotationFailureMessage(
            error,
            message(
              refresh
                ? "content:pdf.highlightsRefreshFailed"
                : "content:pdf.highlightsLoadFailed",
            ),
          ),
        }));
      } finally {
        requests.current.delete(controller);
      }
    },
    [current],
  );
  useEffect(() => {
    if (!sourceId || !revision) {
      active.current = null;
      retireReads();
      return;
    }
    const owner: Activation = {
      sourceId,
      revision,
      admission,
      guard: authService.captureLocalAdmissionGuard(),
      alive: true,
    };
    active.current = owner;
    setSnapshot({ owner, items: [] });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeContentAnnotations(sourceId, revision, () => {
        if (current(owner)) void read(owner, true);
      });
    } catch (error) {
      setSnapshot({
        owner,
        items: [],
        error: annotationFailureMessage(
          error,
          message("content:pdf.highlightsLoadFailed"),
        ),
      });
    }
    void read(owner, false);
    return () => {
      owner.alive = false;
      unsubscribe?.();
      retireReads();
    };
  }, [admission, current, read, retireReads, revision, sourceId]);
  const create = useCallback(
    async (
      value: CreateContentAnnotationPayload,
      clientId: string,
    ): Promise<ContentAnnotation | null> => {
      const owner = active.current;
      if (
        !current(owner) ||
        value.source_id !== owner.sourceId ||
        value.document_revision !== owner.revision
      )
        return null;
      retireReads();
      try {
        const result = await createContentAnnotation(value, clientId);
        if (!current(owner)) return null;
        await read(owner, true);
        return current(owner) ? result : null;
      } catch (error) {
        if (!current(owner) || annotationRequestRetired(error)) return null;
        reportFailure(owner, error, message("content:pdf.highlightSaveFailed"));
        throw error;
      }
    },
    [current, read, reportFailure, retireReads],
  );
  const remove = useCallback(
    async (id: PdfAnnotationId): Promise<boolean> => {
      const owner = active.current;
      if (!current(owner)) return false;
      retireReads();
      try {
        await deleteContentAnnotation(id, owner.revision, owner.sourceId);
        if (!current(owner)) return false;
        await read(owner, true);
        return current(owner);
      } catch (error) {
        if (!current(owner) || annotationRequestRetired(error)) return false;
        reportFailure(
          owner,
          error,
          message("content:pdf.highlightRemoveFailed"),
        );
        throw error;
      }
    },
    [current, read, reportFailure, retireReads],
  );
  const refresh = useCallback(async () => {
    const owner = active.current;
    if (current(owner)) {
      retireReads();
      await read(owner, false, true);
    }
  }, [current, read, retireReads]);
  const visible =
    snapshot.owner &&
    current(snapshot.owner) &&
    snapshot.owner.admission === admission &&
    snapshot.owner.sourceId === sourceId &&
    snapshot.owner.revision === revision;
  const items = visible ? snapshot.items : [];
  const issue = visible
    ? (snapshot.issue ??
      (items.find(
        (item) => item.status === "conflict" || item.status === "restricted",
      )?.status as AnnotationIssue | undefined))
    : undefined;
  return {
    data: {
      items,
      issue,
      error: visible ? snapshot.error : undefined,
      admission,
    },
    actions: { create, remove, refresh },
  };
}
