import {
  runWithRequestDeadline,
  type ContentProgressRequest,
  type ContentProgressResponse,
} from "@noquitlingo/api";
import type { StorageAdapter } from "../platform/adapter";
import type { ReadingProgressBinding } from "./readingProgressBinding";
import {
  acknowledgeReadingProgressOutbox,
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
} from "./readingProgressOutbox";
import {
  notifyContentProgressChanged,
  type ContentProgressOrigin,
} from "./contentProgressEvents";

export type ReadingProgressRequest = ContentProgressRequest & {
  source_type: "epub" | "plain_text";
};

/** One session's progress writer. Persist immediately, serialize remote writes,
 * acknowledge only the exact receipt. Retired-session cleanup may persist under
 * its old identity but can never issue a request through the new account. */
export function createReadingProgressWriter({
  storage,
  binding,
  send,
  onPermissionDenied,
  origin = "unknown",
}: {
  storage: StorageAdapter;
  binding: ReadingProgressBinding;
  send: (
    request: ContentProgressRequest,
    signal: AbortSignal,
  ) => Promise<ContentProgressResponse>;
  onPermissionDenied?: (status: 401 | 403) => void;
  origin?: ContentProgressOrigin;
}) {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    save(request: ReadingProgressRequest): Promise<boolean> {
      const receipt = writeReadingProgressOutbox(storage, binding, request);
      // Observe storage failure even while the previous HTTP write is held.
      void receipt.catch(() => {});
      const result = chain
        .catch(() => {})
        .then(async () => {
          const saved = await receipt;
          if (!binding.isCurrent()) return false;
          const latest = await readReadingProgressOutbox(
            storage,
            binding,
            saved.request.source_type,
            saved.request.source_id,
          );
          if (!binding.isCurrent() || latest?.raw !== saved.raw) return false;
          try {
            const response = await runWithRequestDeadline(
              (signal) => send(saved.request, signal),
              15_000,
            );
            if (!binding.isCurrent()) return false;
            if (
              !response ||
              response.source_type !== saved.request.source_type ||
              response.source_id !== saved.request.source_id
            )
              throw new Error("Progress identity changed");
            await acknowledgeReadingProgressOutbox(storage, saved);
            if (binding.isCurrent())
              notifyContentProgressChanged({
                sourceType: saved.request
                  .source_type as ReadingProgressRequest["source_type"],
                sourceId: saved.request.source_id,
                status: response.is_completed ? "finished" : "progress",
                origin,
              });
            return true;
          } catch (error) {
            const status = (error as { status?: unknown } | null)?.status;
            if (binding.isCurrent() && (status === 401 || status === 403))
              onPermissionDenied?.(status);
            throw error;
          }
        });
      chain = result.catch(() => {});
      return result;
    },
  };
}
