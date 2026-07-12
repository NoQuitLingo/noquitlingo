import { memo, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from "react-native";
import { Check, Play, X } from "lucide-react-native";

import { colorTokens, rgbaToken } from "../../styles/tokens";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastArtworkImage } from "./PodcastArtworkImage";

interface PodcastPlaylistRailRowProps {
  coverImageUrls?: string[];
  isPlaybackDisabled: boolean;
  isPlaying: boolean;
  onDeletePlaylist?: (playlist: PodcastPlaylist) => Promise<void> | void;
  onOpenPlaylist: (playlist: PodcastPlaylist) => void;
  onPlayFromTop: (playlist: PodcastPlaylist) => void;
  playlist: PodcastPlaylist;
}

export const PodcastPlaylistRailRow = memo(function PodcastPlaylistRailRow({
  coverImageUrls = [],
  isPlaybackDisabled,
  isPlaying,
  onDeletePlaylist,
  onOpenPlaylist,
  onPlayFromTop,
  playlist,
}: PodcastPlaylistRailRowProps) {
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const episodeCount = playlist.items.length;
  const canPlay = episodeCount > 0;
  const visibleCoverUrls = coverImageUrls
    .filter((url, index) => coverImageUrls.indexOf(url) === index)
    .slice(0, 3);

  useEffect(() => {
    if (!isConfirmingDelete || isDeleting) return;
    const timeout = setTimeout(() => setIsConfirmingDelete(false), 4000);
    return () => clearTimeout(timeout);
  }, [isConfirmingDelete, isDeleting]);

  const handleDeletePress = async (event?: GestureResponderEvent) => {
    event?.stopPropagation();
    if (!isConfirmingDelete) {
      setIsConfirmingDelete(true);
      return;
    }
    if (!onDeletePlaylist || isDeleting) return;

    try {
      setIsDeleting(true);
      await onDeletePlaylist(playlist);
    } catch {
      setIsConfirmingDelete(false);
    } finally {
      setIsDeleting(false);
    }
  };

  const deleteLabel = isDeleting
    ? `Deleting playlist ${playlist.name}`
    : isConfirmingDelete
      ? `Confirm delete playlist ${playlist.name}`
      : `Delete playlist ${playlist.name}`;

  return (
    <Pressable
      accessible={false}
      android_ripple={{ color: rgbaToken(colorTokens.surface.cardRgb, 0.72) }}
      testID={`playlist-row-${playlist.id}`}
      onPress={() => {
        setIsConfirmingDelete(false);
        onOpenPlaylist(playlist);
      }}
      style={styles.row}
    >
      <Pressable
        android_ripple={{
          color: rgbaToken(colorTokens.overlay.scrimRgb, 0.12),
        }}
        accessibilityLabel={
          canPlay
            ? `Play playlist ${playlist.name} from top`
            : `No episodes in playlist ${playlist.name}`
        }
        accessibilityRole="button"
        accessibilityState={{ disabled: !canPlay || isPlaybackDisabled }}
        disabled={!canPlay || isPlaybackDisabled}
        hitSlop={4}
        onPress={(event) => {
          event?.stopPropagation();
          setIsConfirmingDelete(false);
          onPlayFromTop(playlist);
        }}
        style={[styles.coverButton, !canPlay ? styles.disabled : null]}
      >
        <PlaylistCoverStack
          coverImageUrls={visibleCoverUrls}
          isPlaying={isPlaying}
        />
      </Pressable>

      <View style={styles.nameArea}>
        <Pressable
          accessibilityLabel={`Open playlist ${playlist.name}`}
          accessibilityRole="button"
          hitSlop={4}
          onPressIn={(event) => event?.stopPropagation()}
          onPress={(event) => {
            event?.stopPropagation();
            setIsConfirmingDelete(false);
            onOpenPlaylist(playlist);
          }}
          style={styles.nameButton}
        >
          <Text
            className="text-text-secondary text-base font-semibold"
            numberOfLines={1}
          >
            {playlist.name}
          </Text>
        </Pressable>
      </View>

      <View style={styles.countArea}>
        <Text style={styles.count}>{episodeCount}</Text>
        <Text style={styles.countLabel}>Episodes</Text>
      </View>

      {onDeletePlaylist ? (
        <Pressable
          accessibilityLabel={deleteLabel}
          accessibilityRole="button"
          accessibilityState={{ disabled: isDeleting }}
          disabled={isDeleting}
          hitSlop={4}
          onPress={(event) => void handleDeletePress(event)}
          style={styles.deleteButton}
        >
          {isDeleting ? (
            <ActivityIndicator color={colorTokens.status.error} size="small" />
          ) : isConfirmingDelete ? (
            <Check size={17} color={colorTokens.status.error} />
          ) : (
            <X size={17} color={colorTokens.text.muted} />
          )}
        </Pressable>
      ) : null}
    </Pressable>
  );
});

function PlaylistCoverStack({
  coverImageUrls,
  isPlaying,
}: {
  coverImageUrls: string[];
  isPlaying: boolean;
}) {
  const [frontCover, middleCover, backCover] = coverImageUrls;
  const coverCount = coverImageUrls.length;

  if (!frontCover) {
    return (
      <View style={styles.coverFallback}>
        {isPlaying ? (
          <ActivityIndicator color={colorTokens.text.muted} size="small" />
        ) : (
          <Play size={18} color={colorTokens.text.muted} />
        )}
      </View>
    );
  }

  return (
    <View style={styles.coverStack}>
      {backCover ? (
        <View style={[styles.coverLayer, styles.coverBack]}>
          <PodcastArtworkImage
            className="h-full w-full"
            fallbackIconSize={14}
            testID={`playlist-cover-${backCover}`}
            uri={backCover}
          />
        </View>
      ) : null}
      {middleCover ? (
        <View
          style={[
            styles.coverLayer,
            coverCount === 2 ? styles.coverTwoBack : styles.coverMiddle,
          ]}
        >
          <PodcastArtworkImage
            className="h-full w-full"
            fallbackIconSize={14}
            testID={`playlist-cover-${middleCover}`}
            uri={middleCover}
          />
        </View>
      ) : null}
      <View
        style={[
          styles.coverLayer,
          coverCount === 1
            ? styles.coverSingle
            : coverCount === 2
              ? styles.coverTwoFront
              : styles.coverFront,
        ]}
      >
        <PodcastArtworkImage
          className="h-full w-full"
          fallbackIconSize={14}
          testID={`playlist-cover-${frontCover}`}
          uri={frontCover}
        />
        <View style={styles.coverOverlay}>
          {isPlaying ? (
            <ActivityIndicator color={colorTokens.text.inverse} size="small" />
          ) : (
            <Play size={15} color={colorTokens.text.inverse} />
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.5),
    flexDirection: "row",
    gap: 10,
    minHeight: 80,
    paddingHorizontal: 8,
    paddingVertical: 10,
  },
  coverButton: {
    height: 56,
    width: 64,
  },
  disabled: {
    opacity: 0.55,
  },
  coverStack: {
    height: 56,
    position: "relative",
    width: 64,
  },
  coverFallback: {
    alignItems: "center",
    height: 56,
    justifyContent: "center",
    width: 64,
  },
  coverLayer: {
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.default,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    bottom: 4,
    height: 44,
    overflow: "hidden",
    position: "absolute",
    width: 40,
  },
  coverBack: {
    left: 3,
    transform: [{ rotate: "-14deg" }],
  },
  coverMiddle: {
    right: 3,
    transform: [{ rotate: "14deg" }],
  },
  coverFront: {
    left: 12,
  },
  coverSingle: {
    left: 12,
  },
  coverTwoBack: {
    left: 8,
    transform: [{ rotate: "-8deg" }],
  },
  coverTwoFront: {
    right: 8,
    transform: [{ rotate: "8deg" }],
  },
  coverOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.34),
    justifyContent: "center",
  },
  nameArea: {
    flex: 1,
    minWidth: 0,
  },
  nameButton: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 6,
  },
  countArea: {
    alignItems: "flex-end",
    borderLeftColor: colorTokens.border.subtle,
    borderLeftWidth: StyleSheet.hairlineWidth,
    minWidth: 54,
    paddingLeft: 10,
  },
  count: {
    color: colorTokens.text.secondary,
    fontFamily: "monospace",
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 19,
  },
  countLabel: {
    color: colorTokens.text.muted,
    fontFamily: "monospace",
    fontSize: 8,
    letterSpacing: 1.1,
    marginTop: 4,
    textTransform: "uppercase",
  },
  deleteButton: {
    alignItems: "center",
    height: 38,
    justifyContent: "center",
    width: 34,
  },
});
