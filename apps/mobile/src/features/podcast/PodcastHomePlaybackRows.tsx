import { memo, useCallback, useRef, type ComponentProps } from "react";
import type { PodcastEpisode } from "@lumoralingo/api";
import { usePodcastStore } from "@lumoralingo/store";

import { useEventCallback } from "../../hooks/useEventCallback";
import {
  PodcastHomeDownloadedEpisodeRow,
  PodcastHomeFavoriteEpisodeRow,
} from "./PodcastHomeSurfaces";
import { isSamePodcastEpisodeIdentity } from "./podcastHomeHelpers";
import { preparePodcastArtworkPreview } from "./podcastArtworkPreview";
import { usePodcastEpisodeFinished } from "./usePodcastEpisodeFinished";

function useArtworkPreview(episodeId: number, uris?: string[]) {
  const displayed = useRef<{
    uri: string;
    identity: string | undefined;
  } | null>(null);
  const identity = uris?.[0];
  const onSourceDisplay = useCallback(
    (uri: string) => {
      displayed.current = { uri, identity };
    },
    [identity],
  );
  const prepare = () => {
    const source = displayed.current;
    return preparePodcastArtworkPreview(
      episodeId,
      source && source.identity === identity && uris?.includes(source.uri)
        ? source.uri
        : undefined,
    );
  };
  return { onSourceDisplay, prepare };
}

// Compare every prop, including actions; artwork is a short list of URL values.
// Fresh list callbacks are forwarded below through the existing committed-event
// hook so this boundary never freezes an old episode/action closure.
function equalRowProps<Props extends { artworkUris?: string[] }>(
  previous: Props,
  next: Props,
) {
  const keys = Object.keys(previous) as (keyof Props)[];
  if (keys.length !== Object.keys(next).length) return false;
  return keys.every((key) => {
    if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
    if (key !== "artworkUris") return Object.is(previous[key], next[key]);
    const left = previous.artworkUris;
    const right = next.artworkUris;
    return (
      left === right ||
      Boolean(
        left &&
        right &&
        left.length === right.length &&
        left.every((uri, index) => uri === right[index]),
      )
    );
  });
}

const DownloadedEpisodeRow = memo(
  PodcastHomeDownloadedEpisodeRow,
  equalRowProps,
);
const FavoriteEpisodeRow = memo(PodcastHomeFavoriteEpisodeRow, equalRowProps);

// Retained tabs share the playback store, not a parent-level playback render.
// Each selector stays unchanged for unrelated episodes, including hidden rows.
export const PodcastHomeDownloadedPlaybackRow = memo(
  function PodcastHomeDownloadedPlaybackRow({
    episode,
    artworkUris,
    ...props
  }: Omit<
    ComponentProps<typeof PodcastHomeDownloadedEpisodeRow>,
    | "isActive"
    | "isPlaying"
    | "isBuffering"
    | "onPress"
    | "onArtworkSourceDisplay"
  > & { episode: PodcastEpisode; onPress?: (previewToken?: string) => void }) {
    const isActive = usePodcastStore((state) =>
      isSamePodcastEpisodeIdentity(state.currentEpisode, episode),
    );
    const isPlaying = usePodcastStore(
      (state) =>
        isSamePodcastEpisodeIdentity(state.currentEpisode, episode) &&
        state.isPlaying,
    );
    const isBuffering = usePodcastStore(
      (state) =>
        isSamePodcastEpisodeIdentity(state.currentEpisode, episode) &&
        state.isBuffering,
    );
    // The scoped download projection owns artwork (including metadata repairs).
    // Selecting/dismissing playback must not reorder URLs and remount its image.

    const preview = useArtworkPreview(episode.id, artworkUris);
    const onPress = useEventCallback(() => {
      const token = preview.prepare();
      if (token) props.onPress?.(token);
      else props.onPress?.();
    });
    const onToggleFavorite = useEventCallback(() => props.onToggleFavorite?.());
    const onAddToPlaylist = useEventCallback(() => props.onAddToPlaylist?.());
    const onOpenIntensive = useEventCallback(() => props.onOpenIntensive?.());
    const onDelete = useEventCallback(() => props.onDelete?.());

    return (
      <DownloadedEpisodeRow
        {...props}
        onPress={props.onPress && onPress}
        onToggleFavorite={props.onToggleFavorite && onToggleFavorite}
        onAddToPlaylist={props.onAddToPlaylist && onAddToPlaylist}
        onOpenIntensive={props.onOpenIntensive && onOpenIntensive}
        onDelete={props.onDelete && onDelete}
        artworkUris={artworkUris}
        onArtworkSourceDisplay={preview.onSourceDisplay}
        isActive={isActive}
        isPlaying={isPlaying}
        isBuffering={isBuffering}
      />
    );
  },
);

export const PodcastHomeFavoritePlaybackRow = memo(
  function PodcastHomeFavoritePlaybackRow({
    episodeId,
    artworkUris,
    isFinished: isSavedFinished,
    ...props
  }: Omit<
    ComponentProps<typeof PodcastHomeFavoriteEpisodeRow>,
    | "isCurrent"
    | "isCurrentAndPlaying"
    | "isCurrentAndBuffering"
    | "onPress"
    | "onArtworkSourceDisplay"
  > & { episodeId: number; onPress?: (previewToken?: string) => void }) {
    const isCurrent = usePodcastStore(
      (state) => state.currentEpisode?.id === episodeId,
    );
    const isPlaying = usePodcastStore(
      (state) => state.currentEpisode?.id === episodeId && state.isPlaying,
    );
    const isBuffering = usePodcastStore(
      (state) => state.currentEpisode?.id === episodeId && state.isBuffering,
    );
    const isFinished = usePodcastEpisodeFinished(episodeId, isSavedFinished);

    const preview = useArtworkPreview(episodeId, artworkUris);
    const onPress = useEventCallback(() => {
      const token = preview.prepare();
      if (token) props.onPress?.(token);
      else props.onPress?.();
    });
    const onRemoveFavorite = useEventCallback(() => props.onRemoveFavorite?.());
    const onAddToPlaylist = useEventCallback(() => props.onAddToPlaylist?.());
    const onOpenIntensive = useEventCallback(() => props.onOpenIntensive?.());
    const onToggleDownload = useEventCallback(() => props.onToggleDownload?.());

    return (
      <FavoriteEpisodeRow
        {...props}
        artworkUris={artworkUris}
        onArtworkSourceDisplay={preview.onSourceDisplay}
        onPress={props.onPress && onPress}
        onRemoveFavorite={props.onRemoveFavorite && onRemoveFavorite}
        onAddToPlaylist={props.onAddToPlaylist && onAddToPlaylist}
        onOpenIntensive={props.onOpenIntensive && onOpenIntensive}
        onToggleDownload={props.onToggleDownload && onToggleDownload}
        isCurrent={isCurrent}
        isCurrentAndPlaying={isPlaying}
        isCurrentAndBuffering={isBuffering}
        isFinished={isFinished}
      />
    );
  },
);
