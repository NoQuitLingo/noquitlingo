import { useEffect, useState } from "react";
import { authService } from "@noquitlingo/api";
import type { ContentBundle } from "../../components/content/types";
import { getDesktopExportedAudioRecord } from "../../utils/desktopAudioLibrary";
import { getDesktopPodcastTranscription } from "../../utils/desktopBridge";
import type { ResolvedPodcastAudioSource } from "./podcastAudioSource";
import type { usePodcastPlaybackSource } from "./usePodcastPlaybackSource";

/** Renderer-only projection. Never give the private revision or file identity
 * to a server-backed subtitle, alignment or learning owner. */
export function usePrivatePodcastBundle(
  owner: string | null,
  episodeId: number | undefined,
  playback?: ReturnType<typeof usePodcastPlaybackSource>,
) {
  const api =
    playback && owner && episodeId && !authService.hasHostLocalSubject()
      ? getDesktopPodcastTranscription()
      : undefined;
  const audio = playback?.result;
  const download =
    audio?.source === "desktop-file" && audio.audioUrl
      ? audio.desktopDownload
      : undefined;
  const [probe, setProbe] = useState<{
    audio: ResolvedPodcastAudioSource;
    owner: string;
    episodeId: number;
    bundle: ContentBundle | null;
  }>();

  useEffect(() => {
    if (!api || !owner || !episodeId || !audio || !download) {
      setProbe(undefined);
      return;
    }
    const admitted = authService.captureLocalAdmissionGuard();
    let cancelled = false;
    const current = () => !cancelled && admitted();
    const retire = authService.subscribeRuntimeRetirement(() => {
      if (!admitted()) setProbe(undefined);
    });
    const read = async (): Promise<ContentBundle | null> => {
      if (!(await authService.getVerifiedLocalSubject(owner)) || !current())
        return null;
      // Main verifies the actual file digest and attempt. Compare that receipt
      // to both the playing copy and the index after the asynchronous read.
      const result = await api.read(owner, episodeId);
      if (
        !current() ||
        !result?.segments.length ||
        result.updatedAt !== download.updatedAt
      )
        return null;
      const active = getDesktopExportedAudioRecord(episodeId);
      if (
        !active ||
        active.updatedAt !== download.updatedAt ||
        active.path !== download.path ||
        active.size !== download.size ||
        active.mtimeMs !== download.mtimeMs
      )
        return null;
      return {
        id: `podcast:${episodeId}`,
        source_type: "podcast",
        title: active.sourceTitle ?? "",
        full_text: result.text,
        blocks: result.segments.map((segment) => ({
          type: "audio_segment",
          text: segment.text,
          sentences: [segment.text],
          start_time: segment.start_time,
          end_time: segment.end_time,
          timed_spans: segment.timed_spans,
        })),
        metadata: {
          episode_id: episodeId,
          duration_seconds: result.durationMs / 1000,
        },
      };
    };
    void read()
      .catch(() => null)
      .then((bundle) => {
        if (current()) setProbe({ audio, owner, episodeId, bundle });
      });
    return () => {
      cancelled = true;
      retire();
    };
  }, [api, audio, download, episodeId, owner]);

  // A source retry can replace the download with another file, a browser
  // cache hit or a publisher stream for the very same episode.
  const matched =
    api &&
    download &&
    probe &&
    probe.audio === audio &&
    probe.owner === owner &&
    probe.episodeId === episodeId
      ? probe
      : undefined;
  return {
    pending: Boolean(
      api && (playback?.probingDownload || (download && !matched)),
    ),
    bundle: matched?.bundle,
  };
}
