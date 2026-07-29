import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";

import { getContentPlayerBundle } from "../../api/contentPlayer";
import {
  canUseRealtimeCaptionsForPodcastAudio,
  type PodcastAudioUrlSource,
} from "../../views/player/podcastAudioSource";
import { resolveWsUrl } from "../../utils/backendEndpoint";
import {
  appendRealtimeCaptionProvider,
  appendRealtimeCaptionProxyUpstreamUrl,
  REALTIME_CAPTION_PROXY_WS_PATH,
} from "../../utils/voxtralRealtime";
import { PodcastRealtimeCaptionController } from "./PodcastRealtimeCaptionController";
import {
  createInitialLiveCaptionState,
  reduceLiveCaptionState,
} from "./realtimeCaptionState";
import {
  extractPreparedCaptionSegments,
  getPreparedCaptionDisplay,
  hasPreparedCaptionCoverageAtTime,
  type PreparedCaptionSegment,
} from "./preparedCaptionSync";

const PREPARED_CAPTION_SYNC_INTERVAL_MS = 200;

interface PreparedCaptionSession {
  episodeId: number;
  segments: PreparedCaptionSegment[];
}

interface UsePodcastLiveCaptionsOptions {
  audioRef: MutableRefObject<HTMLAudioElement | null>;
  realtimeCaptionProvider?: string | null;
  realtimeCaptionWsUrl?: string | null;
  addToast: (
    message: string,
    type?: "success" | "error" | "warning" | "info",
    duration?: number,
  ) => void;
}

export function usePodcastLiveCaptions({
  audioRef,
  realtimeCaptionProvider,
  realtimeCaptionWsUrl,
  addToast,
}: UsePodcastLiveCaptionsOptions) {
  const [liveCaptions, setLiveCaptions] = useState(
    createInitialLiveCaptionState,
  );
  const realtimeCaptionControllerRef =
    useRef<PodcastRealtimeCaptionController | null>(null);
  const preparedCaptionSessionRef = useRef<PreparedCaptionSession | null>(null);
  const preparedCaptionCacheRef = useRef<PreparedCaptionSession | null>(null);
  const preparedCaptionLoadAbortRef = useRef<AbortController | null>(null);
  const liveCaptionStartRequestIdRef = useRef(0);
  const liveCaptionStartingRef = useRef(false);
  const activeEpisodeIdRef = useRef<number | null>(null);
  const currentAudioSourceRef = useRef<PodcastAudioUrlSource | null>(null);
  const currentAudioUrlRef = useRef("");

  const syncPreparedCaptionAtTime = useCallback(
    (currentTime: number, paused: boolean) => {
      const session = preparedCaptionSessionRef.current;
      if (!session || activeEpisodeIdRef.current !== session.episodeId) {
        return;
      }

      const display = getPreparedCaptionDisplay(session.segments, currentTime);
      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "prepared-sync",
          status: paused ? "paused" : "synced",
          partialText: display.partialText,
          recentSegments: display.recentSegments,
        }),
      );
    },
    [],
  );

  useEffect(() => {
    if (liveCaptions.source !== "prepared") return;

    const syncFromMediaClock = () => {
      const audio = audioRef.current;
      if (!audio) return;
      syncPreparedCaptionAtTime(audio.currentTime || 0, audio.paused);
    };

    // Electron desktop-file playback does not always deliver `timeupdate`
    // events consistently. Sample the authoritative media clock as a fallback.
    syncFromMediaClock();
    const intervalId = window.setInterval(
      syncFromMediaClock,
      PREPARED_CAPTION_SYNC_INTERVAL_MS,
    );
    return () => window.clearInterval(intervalId);
  }, [audioRef, liveCaptions.source, syncPreparedCaptionAtTime]);

  const prepareForEpisode = useCallback(async (episodeId: number) => {
    activeEpisodeIdRef.current = episodeId;
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;
    if (preparedCaptionCacheRef.current?.episodeId !== episodeId) {
      preparedCaptionCacheRef.current = null;
    }

    await realtimeCaptionControllerRef.current?.dispose();
    realtimeCaptionControllerRef.current = null;
    currentAudioSourceRef.current = null;
    currentAudioUrlRef.current = "";
    setLiveCaptions(createInitialLiveCaptionState());
  }, []);

  const reset = useCallback(async () => {
    activeEpisodeIdRef.current = null;
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;
    preparedCaptionCacheRef.current = null;

    await realtimeCaptionControllerRef.current?.dispose();
    realtimeCaptionControllerRef.current = null;
    currentAudioSourceRef.current = null;
    currentAudioUrlRef.current = "";
    setLiveCaptions(createInitialLiveCaptionState());
  }, []);

  useEffect(
    () => () => {
      activeEpisodeIdRef.current = null;
      liveCaptionStartRequestIdRef.current += 1;
      liveCaptionStartingRef.current = false;
      preparedCaptionLoadAbortRef.current?.abort();
      preparedCaptionLoadAbortRef.current = null;
      preparedCaptionSessionRef.current = null;
      preparedCaptionCacheRef.current = null;
      void realtimeCaptionControllerRef.current?.dispose();
      realtimeCaptionControllerRef.current = null;
    },
    [],
  );

  const setAudioSource = useCallback(
    (source: PodcastAudioUrlSource, audioUrl: string) => {
      currentAudioSourceRef.current = source;
      currentAudioUrlRef.current = audioUrl;
      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "availability",
          isAvailable: canUseRealtimeCaptionsForPodcastAudio(source, audioUrl),
        }),
      );
    },
    [],
  );

  const clearAudioSource = useCallback(() => {
    currentAudioSourceRef.current = null;
    currentAudioUrlRef.current = "";
  }, []);

  const markAudioSourceUnavailable = useCallback(() => {
    currentAudioSourceRef.current = null;
    currentAudioUrlRef.current = "";
    setLiveCaptions((state) =>
      reduceLiveCaptionState(state, {
        type: "availability",
        isAvailable: false,
      }),
    );
  }, []);

  const handlePlaybackStarted = useCallback(
    (currentTime: number) => {
      if (preparedCaptionSessionRef.current) {
        syncPreparedCaptionAtTime(currentTime, false);
      } else {
        realtimeCaptionControllerRef.current?.resume();
      }
    },
    [syncPreparedCaptionAtTime],
  );

  const handlePlaybackPaused = useCallback(
    (currentTime: number, isFinishing: boolean) => {
      if (isFinishing) return;
      if (preparedCaptionSessionRef.current) {
        syncPreparedCaptionAtTime(currentTime, true);
      } else {
        realtimeCaptionControllerRef.current?.pause();
      }
    },
    [syncPreparedCaptionAtTime],
  );

  const handleTimeUpdate = useCallback(
    (currentTime: number, paused: boolean) => {
      if (preparedCaptionSessionRef.current) {
        syncPreparedCaptionAtTime(currentTime, paused);
      }
    },
    [syncPreparedCaptionAtTime],
  );

  const handleSeek = useCallback(
    (currentTime: number, paused: boolean) => {
      if (preparedCaptionSessionRef.current) {
        syncPreparedCaptionAtTime(currentTime, paused);
      } else {
        setLiveCaptions((state) =>
          reduceLiveCaptionState(state, { type: "clear-partial" }),
        );
      }
    },
    [syncPreparedCaptionAtTime],
  );

  const clear = useCallback(() => {
    setLiveCaptions((state) =>
      reduceLiveCaptionState(state, { type: "clear" }),
    );
  }, []);

  const stop = useCallback(async () => {
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;

    const controller = realtimeCaptionControllerRef.current;
    realtimeCaptionControllerRef.current = null;
    if (controller) {
      await controller.stop();
    }
    setLiveCaptions((state) => {
      const cleared = reduceLiveCaptionState(state, { type: "clear" });
      const withoutSource = reduceLiveCaptionState(cleared, {
        type: "source",
        source: null,
      });
      return reduceLiveCaptionState(withoutSource, {
        type: "status",
        status: "idle",
      });
    });
  }, []);

  const start = useCallback(async () => {
    const audio = audioRef.current;
    const episodeId = activeEpisodeIdRef.current;
    if (!audio || episodeId === null) return;

    const isAvailable = canUseRealtimeCaptionsForPodcastAudio(
      currentAudioSourceRef.current,
      currentAudioUrlRef.current,
    );
    if (!isAvailable) {
      addToast("Download episode first to use live captions.", "info");
      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "availability",
          isAvailable: false,
        }),
      );
      return;
    }

    if (
      realtimeCaptionControllerRef.current ||
      preparedCaptionSessionRef.current ||
      liveCaptionStartingRef.current
    ) {
      return;
    }

    const requestId = ++liveCaptionStartRequestIdRef.current;
    liveCaptionStartingRef.current = true;
    const isCurrentRequest = () =>
      liveCaptionStartRequestIdRef.current === requestId &&
      activeEpisodeIdRef.current === episodeId;

    setLiveCaptions((state) => {
      const cleared = reduceLiveCaptionState(state, { type: "clear" });
      const withoutSource = reduceLiveCaptionState(cleared, {
        type: "source",
        source: null,
      });
      return reduceLiveCaptionState(withoutSource, {
        type: "status",
        status: "connecting",
      });
    });

    try {
      // Download metadata can predate a newly completed retranscription. Probe
      // the authoritative bundle instead of using transcript_status as a gate.
      if (currentAudioSourceRef.current === "desktop-file") {
        let preparedSession =
          preparedCaptionCacheRef.current?.episodeId === episodeId
            ? preparedCaptionCacheRef.current
            : null;

        if (!preparedSession) {
          const abortController = new AbortController();
          preparedCaptionLoadAbortRef.current = abortController;
          try {
            const bundle = await getContentPlayerBundle(
              "podcast",
              String(episodeId),
              undefined,
              { signal: abortController.signal },
            );
            const segments = extractPreparedCaptionSegments(bundle);
            if (segments.length > 0) {
              preparedSession = { episodeId, segments };
              preparedCaptionCacheRef.current = preparedSession;
            }
          } catch (error) {
            if (abortController.signal.aborted || !isCurrentRequest()) {
              return;
            }
            const reason =
              error instanceof Error && error.message
                ? ` (${error.message})`
                : "";
            console.info(
              `[Podcast] Prepared captions unavailable${reason}; using realtime captions.`,
            );
          } finally {
            if (preparedCaptionLoadAbortRef.current === abortController) {
              preparedCaptionLoadAbortRef.current = null;
            }
          }
        }

        if (!isCurrentRequest()) return;
        if (
          preparedSession &&
          hasPreparedCaptionCoverageAtTime(
            preparedSession.segments,
            audio.currentTime || 0,
          )
        ) {
          preparedCaptionSessionRef.current = preparedSession;
          syncPreparedCaptionAtTime(audio.currentTime || 0, audio.paused);
          return;
        }
        if (preparedSession) {
          console.info(
            "[Podcast] Prepared captions end before the current playhead; using realtime captions.",
          );
        }
      }

      if (!isCurrentRequest()) return;
      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "source",
          source: "realtime",
        }),
      );

      const controller = new PodcastRealtimeCaptionController({
        audio,
        wsUrl: appendRealtimeCaptionProxyUpstreamUrl(
          appendRealtimeCaptionProvider(
            resolveWsUrl(REALTIME_CAPTION_PROXY_WS_PATH),
            realtimeCaptionProvider,
          ),
          realtimeCaptionWsUrl,
        ),
        onStatus: (status) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "status", status }),
          );
        },
        onDelta: (delta) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "delta", delta }),
          );
        },
        onDone: (text) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "done", text }),
          );
          realtimeCaptionControllerRef.current = null;
        },
        onError: (message) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "error", message }),
          );
          void controller.dispose();
          realtimeCaptionControllerRef.current = null;
        },
      });

      realtimeCaptionControllerRef.current = controller;
      try {
        await controller.start();
      } catch (error) {
        if (!isCurrentRequest()) return;
        realtimeCaptionControllerRef.current = null;
        const message =
          error instanceof Error &&
          error.message === "Realtime caption server unavailable."
            ? error.message
            : "Couldn't capture local playback audio.";
        setLiveCaptions((state) =>
          reduceLiveCaptionState(state, {
            type: "error",
            message,
          }),
        );
      }
    } finally {
      if (liveCaptionStartRequestIdRef.current === requestId) {
        liveCaptionStartingRef.current = false;
      }
    }
  }, [
    addToast,
    audioRef,
    realtimeCaptionProvider,
    realtimeCaptionWsUrl,
    syncPreparedCaptionAtTime,
  ]);

  return {
    data: { liveCaptions },
    actions: {
      clear,
      clearAudioSource,
      handlePlaybackPaused,
      handlePlaybackStarted,
      handleSeek,
      handleTimeUpdate,
      markAudioSourceUnavailable,
      prepareForEpisode,
      reset,
      setAudioSource,
      start,
      stop,
    },
  };
}
