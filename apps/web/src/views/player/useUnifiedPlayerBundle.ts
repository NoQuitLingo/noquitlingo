import { useCallback, useEffect, useRef, useState } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";

import {
  getAudiobookProgress,
  type AudiobookContentOrigin,
} from "../../api/audiobook";
import { getContentPlayerBundle } from "../../api/contentPlayer";
import type { ContentBundle } from "../../components/content/types";
import { getLatestPosition } from "../../utils/localProgress";
import { mergePodcastResumePosition } from "./podcastResumePosition";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import {
  resolvePodcastAudioSource,
  type PodcastAudioUrlSource,
} from "./podcastAudioSource";

interface UseUnifiedPlayerBundleParams {
  sourceType: string | undefined;
  contentId: string | undefined;
  audiobookTrackIndex: number;
  audiobookOrigin?: AudiobookContentOrigin;
  podcastProxyPlaybackEnabled?: boolean;
  desktopLocal?: boolean;
}

export function useUnifiedPlayerBundle({
  sourceType,
  contentId,
  audiobookTrackIndex,
  audiobookOrigin = "auto",
  podcastProxyPlaybackEnabled = false,
  desktopLocal = false,
}: UseUnifiedPlayerBundleParams) {
  const [bundle, setBundle] = useState<ContentBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState("");
  const [podcastAudioSource, setPodcastAudioSource] =
    useState<PodcastAudioUrlSource | null>(null);
  const [audioSourcePending, setAudioSourcePending] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const ownedObjectUrlRef = useRef<string | null>(null);

  const retry = useCallback(() => {
    setReloadVersion((version) => version + 1);
  }, []);

  const replaceOwnedObjectUrl = (nextUrl: string | null) => {
    const previousUrl = ownedObjectUrlRef.current;
    if (previousUrl && previousUrl !== nextUrl) {
      URL.revokeObjectURL(previousUrl);
    }
    ownedObjectUrlRef.current = nextUrl;
  };

  useEffect(() => {
    let cancelled = false;
    const abortController = new AbortController();

    async function loadContent() {
      if (!sourceType || !contentId) {
        setError("incomplete_content_link");
        setLoading(false);
        setAudioUrl("");
        setPodcastAudioSource(null);
        setAudioSourcePending(false);
        return;
      }

      try {
        setLoading(true);
        setError(null);
        setAudioUrl("");
        setAudioSourcePending(sourceType === "podcast");
        replaceOwnedObjectUrl(null);

        const params = new URLSearchParams();
        if (sourceType === "audiobook") {
          // Track parameter for audiobooks
          params.set("track", String(audiobookTrackIndex));
        }

        const data = (await getContentPlayerBundle(
          sourceType,
          contentId,
          params,
          {
            signal: abortController.signal,
            ...(sourceType === "audiobook" ? { audiobookOrigin } : {}),
          },
        )) as ContentBundle;
        if (cancelled) return;

        let enrichedData: ContentBundle = {
          ...data,
          metadata: data.metadata ? { ...data.metadata } : undefined,
        };

        if (cancelled) return;
        setBundle((prev) => {
          if (sourceType !== "podcast") {
            return enrichedData;
          }

          const sameEpisode =
            prev &&
            String(prev.id || "") === String(enrichedData.id || "") &&
            String(prev.source_type || "") ===
              String(enrichedData.source_type || "");

          if (!sameEpisode) {
            return enrichedData;
          }

          const preservedPosition = mergePodcastResumePosition(
            prev?.metadata?.position_seconds,
            enrichedData.metadata?.position_seconds,
          );
          const preservedFinished = Boolean(
            prev?.metadata?.is_finished || enrichedData.metadata?.is_finished,
          );

          return {
            ...enrichedData,
            metadata: {
              ...(enrichedData.metadata || {}),
              position_seconds: preservedPosition,
              is_finished: preservedFinished,
            },
          };
        });
        setLoading(false);

        if (sourceType === "audiobook") {
          void getAudiobookProgress(String(contentId || ""), audiobookOrigin)
            .then((progress) => {
              if (cancelled) return;
              const storedTrack = Math.max(
                0,
                Number(progress?.track_index || 0),
              );
              if (storedTrack !== audiobookTrackIndex) return;

              setBundle((current) => {
                if (
                  !current ||
                  String(current.id || "") !== String(enrichedData.id || "")
                ) {
                  return current;
                }
                return {
                  ...current,
                  metadata: {
                    ...(current.metadata || {}),
                    current_position: Math.max(
                      0,
                      Number(progress?.position_seconds || 0),
                    ),
                  },
                };
              });
            })
            .catch((progressError) => {
              if (!cancelled) {
                reportWebActionFailure(progressError, {
                  operation: "unified_player.audiobook_progress.load",
                  severity: "warning",
                });
              }
            });
        }

        if (sourceType === "podcast") {
          const episodeId = Number(contentId);
          if (Number.isFinite(episodeId) && episodeId > 0) {
            void getLatestPosition(episodeId, { desktopLocal })
              .then((latest) => {
                if (cancelled) return;
                setBundle((current) => {
                  if (!current) return current;
                  return {
                    ...current,
                    metadata: {
                      ...(current.metadata || {}),
                      position_seconds: mergePodcastResumePosition(
                        current.metadata?.position_seconds,
                        Number(latest.position || 0),
                      ),
                      is_finished: Boolean(
                        current.metadata?.is_finished || latest.isFinished,
                      ),
                    },
                  };
                });
              })
              .catch((progressError) => {
                if (!cancelled) {
                  reportWebActionFailure(progressError, {
                    operation: "unified_player.podcast_progress.load",
                    severity: "warning",
                  });
                }
              });
          }
        }

        if (sourceType !== "podcast" || !enrichedData.audio_url) {
          setAudioUrl(enrichedData.audio_url || "");
          setPodcastAudioSource(null);
          setAudioSourcePending(false);
          return;
        }

        try {
          const episodeId = Number(contentId);
          const resolvedAudio = await resolvePodcastAudioSource(
            episodeId,
            enrichedData.audio_url,
            { proxyPlaybackEnabled: podcastProxyPlaybackEnabled },
          );
          const resolvedOwnedObjectUrl =
            resolvedAudio.ownedObjectUrl ??
            (resolvedAudio.audioUrl.startsWith("blob:")
              ? resolvedAudio.audioUrl
              : null);
          if (cancelled) {
            if (resolvedOwnedObjectUrl) {
              URL.revokeObjectURL(resolvedOwnedObjectUrl);
            }
            return;
          }

          replaceOwnedObjectUrl(resolvedOwnedObjectUrl);
          setAudioUrl(resolvedAudio.audioUrl);
          setPodcastAudioSource(resolvedAudio.source);
        } catch (audioSourceError) {
          if (cancelled) return;
          setAudioUrl(enrichedData.audio_url);
          setPodcastAudioSource("remote");
          reportWebActionFailure(audioSourceError, {
            operation: "unified_player.podcast_audio.resolve_local",
            severity: "warning",
          });
        } finally {
          if (!cancelled) {
            setAudioSourcePending(false);
          }
        }
      } catch (e: unknown) {
        if (cancelled) return;
        setAudioSourcePending(false);
        const feedback = resolveWebActionFailure(
          e,
          {
            titleDescriptor: describeMessage("player:errors.openContentTitle"),
            messageDescriptor: describeMessage(
              "player:errors.openContentMessage",
            ),
          },
          { operation: "unified_player.bundle.load" },
        );
        setError(feedback.message);
      } finally {
        if (cancelled) return;
        setLoading(false);
      }
    }

    void loadContent();

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
    podcastProxyPlaybackEnabled,
    desktopLocal,
    reloadVersion,
  ]);

  useEffect(() => {
    return () => {
      replaceOwnedObjectUrl(null);
    };
  }, []);

  return {
    bundle,
    loading,
    error,
    audioUrl,
    podcastAudioSource,
    audioSourcePending,
    retry,
  };
}
