import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import {
  CLIENT_CACHE_LIMITS,
  playerCoreResource,
  type PlayerCore,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { useAiFeaturePermission } from "../../hooks/useAiPermissions";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import {
  usePodcastSubtitleUpdates,
  getActionFailureFeedback,
  isRealtimeCaptionAvailable,
} from "@lumoralingo/shared";
import {
  getClientCapabilitiesSnapshot,
  useClientCapabilities,
  useContinuingClientOffer,
  watchClientOffer,
} from "@lumoralingo/shared/client-policy";
import {
  canUseRealtimeCaptionsForPodcastAudio,
  type PodcastAudioUrlSource,
} from "../../views/player/podcastAudioSource";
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
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

const PREPARED_CAPTION_SYNC_INTERVAL_MS = 200;

interface PreparedCaptionSession {
  scope: string;
  episodeId: number;
  segments: PreparedCaptionSegment[];
  revision: string;
}

interface UsePodcastLiveCaptionsOptions {
  audioRef: MutableRefObject<HTMLAudioElement | null>;
  addToast: (
    message: string,
    type?: "success" | "error" | "warning" | "info",
    duration?: number,
  ) => void;
}

export function usePodcastLiveCaptions({
  audioRef,
  addToast,
}: UsePodcastLiveCaptionsOptions) {
  const { formatMessage, t, locale } = useI18n();

  const cache = getWebClientCache();
  const [liveCaptions, setLiveCaptions] = useState(
    createInitialLiveCaptionState,
  );
  const [canReadPrepared, setCanReadPrepared] = useState(false);
  const offered = isRealtimeCaptionAvailable(
    useClientCapabilities()?.features.captions,
  );
  const realtimeActive =
    liveCaptions.source === "realtime" &&
    liveCaptions.status !== "idle" &&
    liveCaptions.status !== "error";
  const streaming = useContinuingClientOffer(
    offered,
    realtimeActive ? "live-cc" : null,
  );
  const offeredRef = useRef(offered);
  const streamingRef = useRef(streaming);
  const { allowed, canUse, confirm } = useAiFeaturePermission(
    "live_cc",
    streaming && liveCaptions.isAvailable,
  );
  const presentation = useMemo(
    () => ({
      ...liveCaptions,
      isAvailable: liveCaptions.isAvailable && (streaming || canReadPrepared),
      requiresDownload: offered && !liveCaptions.isAvailable,
    }),
    [canReadPrepared, liveCaptions, offered, streaming],
  );
  const [preparedExpiresAt, setPreparedExpiresAt] = useState(0);
  // Reactive subscription inputs; refs below retain synchronous request guards.
  const [subtitleUpdates, setSubtitleUpdates] = useState<{
    episodeId: number | null;
    revision?: string;
    isCoreRefreshing: boolean;
  }>({ episodeId: null, isCoreRefreshing: false });
  const realtimeCaptionControllerRef =
    useRef<PodcastRealtimeCaptionController | null>(null);
  const preparedCaptionSessionRef = useRef<PreparedCaptionSession | null>(null);
  const refreshPreparedRef = useRef<(() => Promise<boolean>) | null>(null);
  const preparedCaptionLoadAbortRef = useRef<AbortController | null>(null);
  const liveCaptionStartRequestIdRef = useRef(0);
  const liveCaptionStartingRef = useRef(false);
  const activeEpisodeIdRef = useRef<number | null>(null);
  const currentAudioSourceRef = useRef<PodcastAudioUrlSource | null>(null);
  const currentAudioUrlRef = useRef("");
  usePodcastSubtitleUpdates({
    cache,
    request: authFetch,
    episodeId: subtitleUpdates.episodeId,
    currentRevision: subtitleUpdates.revision,
    refreshCore: () => refreshPreparedRef.current?.(),
    isCoreRefreshing: subtitleUpdates.isCoreRefreshing,
    enabled: liveCaptions.source === "prepared",
    queryClient: getWebClientReadQueryClient(),
  });

  const syncPreparedCaptionAtTime = useCallback(
    (currentTime: number, paused: boolean) => {
      const session = preparedCaptionSessionRef.current;
      if (
        !session ||
        cache.getScope() !== session.scope ||
        activeEpisodeIdRef.current !== session.episodeId
      ) {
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
    [cache],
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
    setPreparedExpiresAt(0);
    setCanReadPrepared(false);
    setSubtitleUpdates({ episodeId, isCoreRefreshing: false });
    activeEpisodeIdRef.current = episodeId;
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;
    refreshPreparedRef.current = null;

    await realtimeCaptionControllerRef.current?.dispose();
    realtimeCaptionControllerRef.current = null;
    currentAudioSourceRef.current = null;
    currentAudioUrlRef.current = "";
    setLiveCaptions(createInitialLiveCaptionState());
  }, []);

  const reset = useCallback(async () => {
    setPreparedExpiresAt(0);
    setCanReadPrepared(false);
    setSubtitleUpdates({ episodeId: null, isCoreRefreshing: false });
    activeEpisodeIdRef.current = null;
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;
    refreshPreparedRef.current = null;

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
      refreshPreparedRef.current = null;
      void realtimeCaptionControllerRef.current?.dispose();
      realtimeCaptionControllerRef.current = null;
    },
    [],
  );

  useEffect(
    () =>
      cache.subscribe((change) => {
        if (change.kind === "scope") {
          void reset();
        } else if (
          change.scope === cache.getScope() &&
          (!change.domains || change.domains.includes("player-core"))
        ) {
          if (change.kind === "denied") void reset();
          else void refreshPreparedRef.current?.();
        }
      }),
    [cache, reset],
  );

  const setAudioSource = useCallback(
    (source: PodcastAudioUrlSource, audioUrl: string) => {
      setCanReadPrepared(source === "desktop-file");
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
    setCanReadPrepared(false);
    currentAudioSourceRef.current = null;
    currentAudioUrlRef.current = "";
  }, []);

  const markAudioSourceUnavailable = useCallback(() => {
    setCanReadPrepared(false);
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
    setPreparedExpiresAt(0);
    setSubtitleUpdates((state) => ({
      episodeId: state.episodeId,
      isCoreRefreshing: false,
    }));
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;
    refreshPreparedRef.current = null;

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

  useEffect(() => {
    if (!preparedExpiresAt) return;
    const timeout = setTimeout(
      () => {
        if (preparedCaptionSessionRef.current) void stop();
      },
      Math.max(0, preparedExpiresAt - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [preparedExpiresAt, stop]);

  useLayoutEffect(() => {
    offeredRef.current = offered;
    streamingRef.current = streaming;
    const retire = () => {
      const controller = realtimeCaptionControllerRef.current;
      if (!controller) return; // Prepared subtitles don't send audio.
      realtimeCaptionControllerRef.current = null;
      liveCaptionStartRequestIdRef.current += 1;
      liveCaptionStartingRef.current = false;
      void controller.dispose();
      setLiveCaptions((state) => ({
        ...createInitialLiveCaptionState(),
        isAvailable: state.isAvailable,
      }));
    };
    if (!streaming || !allowed) return retire();
    // Observe withdrawal even if React batches Off → On into a single render.
    if (realtimeActive) {
      const check = () => {
        if (!canUse()) retire();
      };
      check();
      return getWebClientReadQueryClient().getQueryCache().subscribe(check);
    }
  }, [allowed, canUse, offered, realtimeActive, streaming]);

  const start = useCallback(async () => {
    const audio = audioRef.current;
    const episodeId = activeEpisodeIdRef.current;
    const admission = cache.getAdmission();
    const scope = admission.scope;
    if (!audio || episodeId === null || !scope) return;

    if (!offeredRef.current && currentAudioSourceRef.current !== "desktop-file")
      return;
    const isAvailable = canUseRealtimeCaptionsForPodcastAudio(
      currentAudioSourceRef.current,
      currentAudioUrlRef.current,
    );
    if (!isAvailable) {
      addToast(t("podcast:player.liveCaptions.downloadFirst"), "info");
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
      activeEpisodeIdRef.current === episodeId &&
      cache.getAdmission().epoch === admission.epoch;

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
      // Render scoped saved subtitles before validation. Download metadata can
      // predate a completed retranscription, so it is not an availability gate.
      if (currentAudioSourceRef.current === "desktop-file") {
        const resource = playerCoreResource(authFetch, {
          sourceType: "podcast",
          contentId: String(episodeId),
          locale,
        });
        const readPrepared = async () => {
          if (!isCurrentRequest()) return false;
          preparedCaptionLoadAbortRef.current?.abort();
          const abortController = new AbortController();
          preparedCaptionLoadAbortRef.current = abortController;
          setSubtitleUpdates((state) => ({ ...state, isCoreRefreshing: true }));
          const adopt = (bundle: PlayerCore, updatedAt: number) => {
            if (abortController.signal.aborted || !isCurrentRequest()) return;
            const segments = extractPreparedCaptionSegments(bundle);
            preparedCaptionSessionRef.current =
              segments.length &&
              hasPreparedCaptionCoverageAtTime(segments, audio.currentTime || 0)
                ? {
                    scope,
                    episodeId,
                    segments,
                    revision: String(
                      bundle.metadata?.transcript_revision ?? "unknown",
                    ),
                  }
                : null;
            setSubtitleUpdates({
              episodeId,
              revision: preparedCaptionSessionRef.current?.revision,
              isCoreRefreshing: true,
            });
            if (preparedCaptionSessionRef.current) {
              setPreparedExpiresAt(
                updatedAt +
                  CLIENT_CACHE_LIMITS.domains["player-core"].displayMs,
              );
              syncPreparedCaptionAtTime(audio.currentTime || 0, audio.paused);
            } else {
              setPreparedExpiresAt(0);
              setLiveCaptions((state) => ({
                ...createInitialLiveCaptionState(),
                isAvailable: state.isAvailable,
              }));
            }
          };
          try {
            const result = await cache.read(resource, {
              force: true,
              signal: abortController.signal,
              onCached: (cached) => adopt(cached.data, cached.updatedAt),
            });
            adopt(result.data, result.updatedAt);
          } catch (error) {
            if (abortController.signal.aborted || !isCurrentRequest()) {
              return false;
            }
            reportWebActionFailure(error, {
              operation: "podcast.prepared_captions.load",
              severity: "warning",
            });
          } finally {
            if (preparedCaptionLoadAbortRef.current === abortController) {
              preparedCaptionLoadAbortRef.current = null;
              setSubtitleUpdates((state) => ({
                ...state,
                isCoreRefreshing: false,
              }));
            }
          }
          return true;
        };
        refreshPreparedRef.current = readPrepared;
        if (!(await readPrepared())) return;

        if (!isCurrentRequest()) return;
        // readPrepared's async callbacks may have installed a session after
        // the early re-entry guard narrowed this ref to null.
        const preparedSession =
          preparedCaptionSessionRef.current as PreparedCaptionSession | null;
        if (
          preparedSession &&
          hasPreparedCaptionCoverageAtTime(
            preparedSession.segments,
            audio.currentTime || 0,
          )
        ) {
          syncPreparedCaptionAtTime(audio.currentTime || 0, audio.paused);
          return;
        }
        refreshPreparedRef.current = null;
      }

      if (!isCurrentRequest()) return;
      // The controller does not yet exist while consent is being rechecked.
      // A temporary withdrawal cancels this gesture even if restored before
      // the promise settles. Do not disturb the prepared subtitle path.
      let withdrawn = false;
      let permitted = false;
      if (offeredRef.current && canUse()) {
        const offOffer = watchClientOffer(
          (caps) => isRealtimeCaptionAvailable(caps.features.captions),
          () => {
            withdrawn = true;
          },
        );
        const offConsent = getWebClientReadQueryClient()
          .getQueryCache()
          .subscribe(() => {
            if (!canUse()) withdrawn = true;
          });
        try {
          permitted = await confirm();
        } finally {
          offOffer();
          offConsent();
        }
      }
      if (!isCurrentRequest()) return;
      if (withdrawn || !offeredRef.current || !permitted || !canUse()) {
        if (!withdrawn && offeredRef.current)
          addToast(t("settings:aiConsent.permissionRequired"), "info");
        setLiveCaptions((state) => ({
          ...createInitialLiveCaptionState(),
          isAvailable: state.isAvailable,
        }));
        return;
      }

      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "source",
          source: "realtime",
        }),
      );

      const controller = new PodcastRealtimeCaptionController({
        audio,
        canOpen: () =>
          isCurrentRequest() &&
          isRealtimeCaptionAvailable(
            getClientCapabilitiesSnapshot()?.features.captions,
          ),
        canUse: () => streamingRef.current && canUse(),
        onStatus: (status) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "status", status }),
          );
        },
        onPartial: (text) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "partial", text }),
          );
        },
        onDone: (text) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "done", text }),
          );
          realtimeCaptionControllerRef.current = null;
        },
        onError: (_message, failure) => {
          if (realtimeCaptionControllerRef.current !== controller) return;

          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, {
              type: "error",
              message: formatMessage(
                getActionFailureFeedback(failure, {
                  messageDescriptor: describeMessage(
                    "podcast:player.liveCaptions.stoppedMessage",
                  ),
                }).messageDescriptor,
              ),
            }),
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
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:player.liveCaptions.notStartedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:player.liveCaptions.notStartedMessage",
            ),
          },
          { operation: "podcast.live_captions.start" },
        );
        setLiveCaptions((state) =>
          reduceLiveCaptionState(state, {
            type: "error",
            message: formatMessage(feedback.messageDescriptor),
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
    cache,
    canUse,
    confirm,
    formatMessage,
    locale,
    syncPreparedCaptionAtTime,
    t,
  ]);

  return {
    data: { liveCaptions: presentation },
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
