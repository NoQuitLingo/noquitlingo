import { useEffect, useRef, useState } from "react";

import { getAudiobookProgress } from "../../api/audiobook";
import { getContentPlayerBundle } from "../../api/contentPlayer";
import type { ContentBundle } from "../../components/content/types";
import { getLatestPosition } from "../../utils/localProgress";
import { mergePodcastResumePosition } from "./podcastResumePosition";
import { resolvePodcastAudioSource } from "./podcastAudioSource";

interface UseUnifiedPlayerBundleParams {
  sourceType: string | undefined;
  contentId: string | undefined;
  audiobookTrackIndex: number;
  podcastProxyPlaybackEnabled?: boolean;
  desktopLocal?: boolean;
}

export function useUnifiedPlayerBundle({
  sourceType,
  contentId,
  audiobookTrackIndex,
  podcastProxyPlaybackEnabled = false,
  desktopLocal = false,
}: UseUnifiedPlayerBundleParams) {
  const [bundle, setBundle] = useState<ContentBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const ownedObjectUrlRef = useRef<string | null>(null);

  const replaceOwnedObjectUrl = (nextUrl: string | null) => {
    const previousUrl = ownedObjectUrlRef.current;
    if (previousUrl && previousUrl !== nextUrl) {
      URL.revokeObjectURL(previousUrl);
    }
    ownedObjectUrlRef.current = nextUrl;
  };

  useEffect(() => {
    let cancelled = false;

    async function loadContent() {
      if (!sourceType || !contentId) {
        setError("Invalid player route parameters");
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        setError(null);

        const params = new URLSearchParams();
        if (sourceType === "audiobook") {
          // Track parameter for audiobooks
          params.set("track", String(audiobookTrackIndex));
        }

        const data = (await getContentPlayerBundle(
          sourceType,
          contentId,
          params,
        )) as ContentBundle;
        if (cancelled) return;

        let enrichedData: ContentBundle = {
          ...data,
          metadata: data.metadata ? { ...data.metadata } : undefined,
        };

        if (sourceType === "audiobook") {
          try {
            const progress = (await getAudiobookProgress(
              String(contentId || ""),
            )) as {
              track_index?: number;
              position_seconds?: number;
            };
            if (cancelled) return;
            const storedTrack = Math.max(0, Number(progress.track_index || 0));
            if (storedTrack === audiobookTrackIndex) {
              enrichedData = {
                ...enrichedData,
                metadata: {
                  ...(enrichedData.metadata || {}),
                  current_position: Math.max(
                    0,
                    Number(progress.position_seconds || 0),
                  ),
                },
              };
            }
          } catch (progressError) {
            if (cancelled) return;
            console.warn(
              "[UnifiedPlayer] Failed to load audiobook progress:",
              progressError,
            );
          }
        }

        let nextOwnedObjectUrl: string | null = null;
        if (sourceType === "podcast" && enrichedData.audio_url) {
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
          nextOwnedObjectUrl = resolvedOwnedObjectUrl;
          enrichedData = {
            ...enrichedData,
            audio_url: resolvedAudio.audioUrl,
          };
          console.log(
            "[UnifiedPlayer] Podcast audio source:",
            resolvedAudio.source,
          );
        }

        if (cancelled) return;
        replaceOwnedObjectUrl(nextOwnedObjectUrl);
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
                  console.warn(
                    "[UnifiedPlayer] Failed to load latest podcast position:",
                    progressError,
                  );
                }
              });
          }
        }
      } catch (e: unknown) {
        if (cancelled) return;
        if (e instanceof Error) {
          setError(e.message);
        } else {
          setError("Unknown error");
        }
      } finally {
        if (cancelled) return;
        setLoading(false);
      }
    }

    void loadContent();

    return () => {
      cancelled = true;
    };
  }, [
    sourceType,
    contentId,
    audiobookTrackIndex,
    podcastProxyPlaybackEnabled,
    desktopLocal,
  ]);

  useEffect(() => {
    return () => {
      replaceOwnedObjectUrl(null);
    };
  }, []);

  return { bundle, loading, error };
}
