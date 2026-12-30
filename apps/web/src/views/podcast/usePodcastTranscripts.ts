import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState,
  useSyncExternalStore,
} from "react";
import { authService } from "@noquitlingo/api";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { subscribePodcastBackgroundTasks } from "@noquitlingo/shared/current-activity";
import { LOCAL_DATA_LIMITS } from "@noquitlingo/shared/local-data";
import { getPodcastTranscriptionJobsBatch } from "../../api/podcast";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { getAuthSessionScope, subscribeAuthSessionScope } from "../../api/auth";
import {
  isTranscriptActiveStatus,
  resolveTranscriptVisualState,
} from "../../components/podcast/transcriptStatus";
import { useToast } from "../../components/ui";
import { useGlobalState } from "../../context/GlobalContext";
import { usePodcast, type PodcastEpisode } from "../../context/PodcastContext";
import { getDesktopPodcastTranscription } from "../../utils/desktopBridge";
import { usePodcastDevicePreferences } from "../../utils/devicePodcast";
import {
  cacheDesktopLocalPodcastEpisode,
  type LocalPodcastFeedLike,
} from "../../utils/podcastLocalAdapter";
import {
  getPodcastDeviceTask,
  PodcastModelNotInstalledError,
  subscribePrivatePodcastTranscripts,
} from "./podcastDeviceTranscription";
import { getErrorMessage } from "./podcastFeedFormat";
import { mapActiveTranscriptionJobsToTranscriptStatus } from "./podcastTranscriptionJobs";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
import {
  runDesktopPodcastTranscription,
  useDesktopPodcastTranscriptionAvailable,
  type DesktopTranscriptionExecutor,
} from "./runDesktopPodcastTranscription";

const empty: ReadonlySet<number> = new Set();

/** Match only downloaded candidates, never just an episode ID or the saved
 * badge. Main verifies the current file against the private result's digest. */
function usePrivatePodcastTranscripts(
  localOnly: boolean,
  episodeIds: readonly number[],
  offlineEpisodes: ReadonlySet<number>,
) {
  const api = localOnly ? undefined : getDesktopPodcastTranscription();
  const scope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    getAuthSessionScope,
  );
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const [result, setResult] = useState<{
    scope: string;
    key: string;
    revision: number;
    current: () => boolean;
    ready: ReadonlySet<number>;
  }>();
  const key =
    api && scope && !authService.hasHostLocalSubject()
      ? episodeIds.filter((id) => offlineEpisodes.has(id)).join(",")
      : "";
  useEffect(() => subscribePrivatePodcastTranscripts(refresh), []);
  useEffect(() => {
    if (!key || !scope || !api) {
      setResult(undefined);
      return;
    }
    const current = authService.captureLocalAdmissionGuard();
    const retire = authService.subscribeRuntimeRetirement(() => {
      if (!current()) refresh();
    });
    let disposed = false;
    void (async () => {
      const ready = new Set<number>();
      const ids = key.split(",").map(Number);
      try {
        if (await authService.getVerifiedLocalSubject(scope)) {
          const size = LOCAL_DATA_LIMITS.page;
          for (let offset = 0; offset < ids.length; offset += size) {
            if (!current() || disposed) return;
            const batch = ids.slice(offset, offset + size);
            const matches = await api.ready(scope, batch);
            for (const id of matches) if (batch.includes(id)) ready.add(id);
          }
        }
      } catch {
        // Private readiness is optional enrichment, not a Cloud prerequisite.
      }
      if (current() && !disposed)
        setResult({ scope, key, revision, current, ready });
    })();
    return () => {
      disposed = true;
      retire();
    };
  }, [api, key, revision, scope]);
  const matched =
    result &&
    result.key === key &&
    result.scope === scope &&
    result.revision === revision &&
    result.current()
      ? result.ready
      : undefined;
  return { scope, ready: matched ?? empty, checking: Boolean(key && !matched) };
}

// Local actions have a status only. A server batch can also confirm whether a
// transcript is actually published, independently of any replacement job.
type TranscriptState = Record<
  number,
  string | { status?: string; available: boolean }
>;

type SavedJobCheck = { current: () => boolean } & (
  | { source: "favorites" }
  | { source: "downloads"; fallback: Record<number, string> }
);

// A completed metadata read owns a single optional jobs batch. Intermediate
// indexed/cached rows and local UI patches must not start another read.
export function useSavedPodcastJobCheck(
  remoteEpisodeIds: number[],
  setTranscriptStatus: React.Dispatch<React.SetStateAction<TranscriptState>>,
) {
  const [check, requestCheck] = useState<SavedJobCheck>();
  useEffect(() => {
    if (!remoteEpisodeIds.length || !check?.current()) return;
    let disposed = false;
    void getPodcastTranscriptionJobsBatch(remoteEpisodeIds)
      .catch((error: unknown) => {
        if (!disposed && check.current() && check.source === "favorites")
          reportWebActionFailure(error, {
            operation: "podcast.favorites.jobs.load",
            severity: "warning",
          });
        return null;
      })
      .then((batch) => {
        if (disposed || !check.current()) return;
        const jobs = mapActiveTranscriptionJobsToTranscriptStatus(
          batch ?? { jobs: {} },
        );
        const updates: TranscriptState = {};
        for (const id of remoteEpisodeIds) {
          const available = batch?.transcripts?.[id]?.available;
          if (typeof available === "boolean")
            updates[id] = { status: jobs[id], available };
          else if (jobs[id]) updates[id] = jobs[id];
          else if (check.source === "downloads")
            updates[id] = check.fallback[id];
        }
        setTranscriptStatus((previous) => ({ ...previous, ...updates }));
      });
    return () => {
      disposed = true;
    };
  }, [check, remoteEpisodeIds, setTranscriptStatus]);
  return requestCheck;
}

type Generation = {
  episode: PodcastEpisode;
  feed?: LocalPodcastFeedLike | null;
  forceRestart: boolean;
  isSurfaceCurrent: () => boolean;
  finishPreparing?: () => void;
  onPublished: (executor: "desktop_local" | "publisher_url") => void;
};

/** Private state overlays the three lists, but never enters a shared episode,
 * the legacy desktop-local resume records, or Cloud polling. */
export function usePodcastTranscripts(
  localOnly: boolean,
  episodeIds: readonly number[],
) {
  const {
    offlineEpisodes,
    offlineEpisodesLoading,
    startDownload,
    cancelDownload,
    downloadState,
  } = usePodcast();
  const {
    state: { settings },
  } = useGlobalState();
  const { addToast } = useToast();
  const { t } = useI18n();
  const { provider: connectedProvider } = usePodcastDevicePreferences();
  const provider = localOnly ? "cloud" : connectedProvider;
  const device = provider === "device";
  const { scope, ready, checking } = usePrivatePodcastTranscripts(
    localOnly,
    episodeIds,
    offlineEpisodes,
  );
  const deviceTask = useSyncExternalStore(
    subscribePodcastBackgroundTasks,
    getPodcastDeviceTask,
  );
  const activeId = deviceTask ? Number(deviceTask.resource.id) : undefined;
  const awaitingLocal =
    checking ||
    Boolean(
      !localOnly && offlineEpisodesLoading && getDesktopPodcastTranscription(),
    );
  const canTranscribe =
    useDesktopPodcastTranscriptionAvailable(localOnly, device) &&
    !awaitingLocal &&
    !(device && deviceTask);
  const showSharedJobStatus = !device && !awaitingLocal;
  const remoteKey =
    localOnly || !showSharedJobStatus
      ? ""
      : episodeIds.filter((id) => !ready.has(id) && id !== activeId).join(",");
  const remoteEpisodeIds = useMemo(
    () => (remoteKey ? remoteKey.split(",").map(Number) : []),
    [remoteKey],
  );
  const [transcriptStatus, setTranscriptStatus] = useState<TranscriptState>({});
  const [retranscribingEpisodeIds, setRetranscribingEpisodeIds] = useState<
    Record<number, boolean>
  >({});
  const resetTranscriptStatus = useCallback(() => {
    setTranscriptStatus({});
    setRetranscribingEpisodeIds({});
  }, []);
  const clearRetranscribingEpisode = useCallback((episodeId: number) => {
    setRetranscribingEpisodeIds((prev) => {
      if (!prev[episodeId]) return prev;
      const next = { ...prev };
      delete next[episodeId];
      return next;
    });
  }, []);
  const resolveStatus = useCallback(
    (
      episodeId: number,
      remoteStatus?: string,
      jobStatus?: string,
      published?: boolean,
    ) => {
      if (deviceTask && episodeId === activeId) {
        if (deviceTask.operation === "retranscribe") return "retranscribing";
        return deviceTask.stage === "queued" ||
          deviceTask.stage === "downloading"
          ? "pending"
          : "processing";
      }
      if (ready.has(episodeId)) return "completed";
      const saved = transcriptStatus[episodeId];
      const { status, available } =
        typeof saved === "string"
          ? { status: saved, available: undefined }
          : (saved ?? { status: jobStatus, available: published });
      const readyToRead =
        available ?? (remoteStatus === "completed" || status === "completed");
      if (!showSharedJobStatus) return readyToRead ? "completed" : "none";
      const state = resolveTranscriptVisualState({
        remoteStatus: available === undefined ? remoteStatus : undefined,
        localStatus: status,
        isRetranscribing: retranscribingEpisodeIds[episodeId] === true,
      });
      // A live job owns progress. Once it ends, a failed replacement can leave
      // readable segments, and a completed job can leave none.
      if (isTranscriptActiveStatus(state)) return state;
      if (readyToRead) return "completed";
      return state === "completed" ? "none" : state;
    },
    [
      activeId,
      deviceTask,
      ready,
      retranscribingEpisodeIds,
      showSharedJobStatus,
      transcriptStatus,
    ],
  );

  const generate = useCallback(
    async ({
      episode,
      feed,
      forceRestart,
      isSurfaceCurrent,
      finishPreparing,
      onPublished,
    }: Generation) => {
      if (!isSurfaceCurrent()) return;
      if (device && downloadState[episode.id]?.status === "downloading") {
        addToast(t("podcast:feed.download.downloading"), "info");
        return;
      }
      let executor: DesktopTranscriptionExecutor | undefined;
      const setSharedStatus = (status: string) => {
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: status }));
        if (executor === "desktop_local" || status === "completed")
          void cacheDesktopLocalPodcastEpisode(
            { ...episode, transcript_status: status },
            feed,
          );
      };
      try {
        const completed = await runDesktopPodcastTranscription({
          episodeId: episode.id,
          force: forceRestart,
          localOnly,
          expectedProvider: provider,
          isSurfaceCurrent,
          onAccepted: (accepted) => {
            executor = accepted;
            finishPreparing?.();
            if (accepted === "device") return;
            if (forceRestart)
              setRetranscribingEpisodeIds((prev) => ({
                ...prev,
                [episode.id]: true,
              }));
            else clearRetranscribingEpisode(episode.id);
            setSharedStatus("pending");
          },
          needsDownload: !offlineEpisodes.has(episode.id),
          ensureDownloaded: async (signal) => {
            if (!signal) {
              if (!isSurfaceCurrent()) throw new Error();
              void cacheDesktopLocalPodcastEpisode(episode, feed);
              return startDownload(episode);
            }
            // Only acquiring a missing copy needs live metadata. Never require
            // a network preflight to open or transcribe a saved episode.
            const resolved = await resolvePodcastReadAction(episode, {
              allowDownloadedAudio: false,
              localOnly: false,
              expectedScope: scope,
              signal,
            });
            if (signal.aborted) return;
            const abort = () => cancelDownload(episode.id);
            signal.addEventListener("abort", abort);
            try {
              await startDownload(resolved.episode);
            } finally {
              signal.removeEventListener("abort", abort);
            }
          },
          onStage: (stage, hardware) => {
            if (!isSurfaceCurrent()) return;
            if (stage === "downloading") {
              addToast(
                t(
                  forceRestart
                    ? "podcast:feed.transcript.downloadingAgain"
                    : "podcast:feed.transcript.downloading",
                ),
                "info",
              );
            } else if (stage === "transcribing") {
              if (executor !== "device")
                setTranscriptStatus((prev) => ({
                  ...prev,
                  [episode.id]: "processing",
                }));
              const notice = t(
                executor === "publisher_url"
                  ? "podcast:transcription.startedNotice"
                  : forceRestart
                    ? "podcast:feed.transcript.regenerating"
                    : "podcast:feed.transcript.generating",
              );
              addToast(hardware ? `${notice} · ${hardware}` : notice, "info");
            }
          },
          transcriptionRemoteUrl: settings.transcriptionRemoteUrl,
          activity: {
            episodeTitle: episode.title,
            operation: forceRestart ? "retranscribe" : "transcribe",
            resource: {
              type: "podcast_episode",
              id: String(episode.id),
              title: episode.title,
              sourceId: feed?.id == null ? undefined : String(feed.id),
              sourceTitle: feed?.title ?? undefined,
            },
          },
        });
        if (!completed || !isSurfaceCurrent()) return;
        if (executor && executor !== "device") {
          clearRetranscribingEpisode(episode.id);
          setSharedStatus("completed");
          onPublished(executor);
        }
        addToast(
          t(
            forceRestart
              ? "podcast:feed.transcript.regeneratedToast"
              : "podcast:feed.transcript.readyToast",
          ),
          "success",
        );
      } catch (error) {
        if (!isSurfaceCurrent()) return;
        if (device) {
          addToast(
            t(
              error instanceof PodcastModelNotInstalledError
                ? "podcast:device.installFirst"
                : executor
                  ? "podcast:feed.transcript.completeFailed"
                  : "podcast:feed.transcript.startFailed",
            ),
            "error",
          );
          return;
        }
        clearRetranscribingEpisode(episode.id);
        if (executor) setSharedStatus("failed");
        addToast(
          getErrorMessage(
            error,
            describeMessage("podcast:feed.transcript.startFailed"),
            "podcast.transcription.start",
          ),
          "error",
        );
      }
    },
    [
      addToast,
      cancelDownload,
      clearRetranscribingEpisode,
      device,
      downloadState,
      localOnly,
      offlineEpisodes,
      provider,
      scope,
      settings.transcriptionRemoteUrl,
      startDownload,
      t,
    ],
  );

  return {
    device,
    deviceTask,
    activeId,
    ready,
    scope,
    remoteEpisodeIds,
    canTranscribe,
    resolveStatus,
    generate,
    setTranscriptStatus,
    resetTranscriptStatus,
    clearRetranscribingEpisode,
    retranscribingEpisodeIds,
  };
}
