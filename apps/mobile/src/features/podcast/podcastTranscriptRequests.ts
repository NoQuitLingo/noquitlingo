import { useSyncExternalStore } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { authService, podcastApi } from "@noquitlingo/api";
import type { TranscriptVisualState as TranscriptStatus } from "../../components/podcast/transcriptStatus";

type Statuses = Readonly<Record<number, TranscriptStatus>>;
const empty: Statuses = {};
export const MOBILE_TRANSCRIPTION_SOURCE = "mobile:podcast-transcription";
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};

// Only the active runtime may own requests. A request outlives its route, not
// its login. The snapshot contains no episode metadata, credentials or files.
let owner:
  | {
      scope: string;
      current: () => boolean;
      active: Set<number>;
      statuses: Statuses;
      wake?: () => void;
      waiting?: Promise<void>;
      batch?: Map<
        number,
        ReturnType<typeof podcastApi.getTranscriptionJobsBatch>
      >;
    }
  | undefined;

function notify() {
  for (const listener of listeners) listener();
}

export function resetPodcastTranscriptRequests() {
  const previous = owner;
  owner = undefined;
  previous?.wake?.();
  notify();
}

export function usePodcastTranscriptStatuses(scope?: string | null) {
  return useSyncExternalStore(subscribe, () =>
    owner && owner.scope === scope && owner.current() ? owner.statuses : empty,
  );
}

export function isPodcastTranscriptTracked(scope: string, episodeId: number) {
  return Boolean(
    owner &&
    owner.scope === scope &&
    owner.current() &&
    owner.active.has(episodeId),
  );
}

export function claimTranscriptRequest(
  scopeKey: string | null | undefined,
  episodeId: number,
  initial: TranscriptStatus = "pending",
) {
  const scope = scopeKey ?? "";
  if (!owner?.current() || (!owner.scope && scope)) {
    owner = {
      scope,
      current: authService.captureRuntimeGuard(),
      active: new Set(),
      statuses: empty,
    };
  }
  const runtime = owner;
  if (runtime.scope !== scope || runtime.active.has(episodeId)) return;
  runtime.active.add(episodeId);
  const previous = runtime.statuses[episodeId];
  const isCurrent = () => owner === runtime && runtime.current();
  const set = (status?: TranscriptStatus) => {
    if (!isCurrent() || runtime.statuses[episodeId] === status) return;
    const next = { ...runtime.statuses };
    if (status) next[episodeId] = status;
    else delete next[episodeId];
    runtime.statuses = next;
    notify();
  };
  // Acknowledge before any await. Failed admission restores the previous action.
  set(initial);
  let settled: TranscriptStatus | undefined;
  return {
    isCurrent,
    async read() {
      // A lone job can use the active-only lookup even outside a subscription.
      // Concurrent jobs share bounded batch reads.
      if (runtime.active.size === 1) {
        return { job: await podcastApi.getCurrentTranscriptionJob(episodeId) };
      }
      const batches = (runtime.batch ??= new Map());
      let pending = batches.get(episodeId);
      if (!pending) {
        const ids = [episodeId];
        for (const id of runtime.active) {
          if (id !== episodeId && !batches.has(id)) ids.push(id);
          if (ids.length === 100) break;
        }
        pending = podcastApi.getTranscriptionJobsBatch(ids);
        for (const id of ids) batches.set(id, pending);
      }
      const { jobs, transcripts } = await pending;
      const job = jobs[episodeId];
      return {
        job: job?.episode_id === episodeId ? job : null,
        available: transcripts?.[episodeId]?.available,
      };
    },
    wait() {
      if (!runtime.waiting) {
        runtime.waiting = new Promise<void>((resolve) => {
          const resume = () => {
            if (
              isCurrent() &&
              (!onlineManager.isOnline() || !focusManager.isFocused())
            )
              return;
            clearTimeout(timer);
            unsubscribeFocus();
            unsubscribeOnline();
            runtime.wake = runtime.waiting = runtime.batch = undefined;
            resolve();
          };
          const timer = setTimeout(resume, 5000);
          const unsubscribeFocus = focusManager.subscribe(resume);
          const unsubscribeOnline = onlineManager.subscribe(resume);
          runtime.wake = resume;
        });
      }
      return runtime.waiting;
    },
    publish(status: TranscriptStatus) {
      settled =
        status === "pending" || status === "processing" ? undefined : status;
      set(status);
    },
    release() {
      runtime.active.delete(episodeId);
      runtime.batch?.delete(episodeId);
      set(settled ?? previous);
    },
  };
}
