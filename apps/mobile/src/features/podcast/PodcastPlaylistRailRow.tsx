import { memo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from "react-native";
import { Play, X } from "lucide-react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { rgbaToken } from "../../styles/tokens";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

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
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const [isDeleting, setIsDeleting] = useState(false);
  const episodeCount = playlist.items.length;
  const canPlay = episodeCount > 0;
  const visibleCoverUrls = coverImageUrls
    .filter((url, index) => coverImageUrls.indexOf(url) === index)
    .slice(0, 3);

  const handleDeletePress = async (event?: GestureResponderEvent) => {
    event?.stopPropagation();
    if (!onDeletePlaylist || isDeleting) return;

    const confirmed = await confirmNativeDialog({
      title: describeMessage("podcast:playlists.deleteConfirmTitle", {
        name: playlist.name,
      }),
      message: describeMessage("podcast:playlists.deleteConfirmMessage"),
      confirmLabel: describeMessage("common:actions.delete"),
      role: "destructive",
    });
    if (!confirmed) return;

    try {
      setIsDeleting(true);
      await onDeletePlaylist(playlist);
    } finally {
      setIsDeleting(false);
    }
  };

  const deleteLabel = t(
    isDeleting
      ? "podcast:playlists.deleting"
      : "podcast:actions.deletePlaylist",
    { name: playlist.name, title: playlist.name },
  );

  return (
    <Pressable
      accessible={false}
      android_ripple={{ color: rgbaToken(colors.surface.cardRgb, 0.72) }}
      testID={`playlist-row-${playlist.id}`}
      onPress={() => {
        onOpenPlaylist(playlist);
      }}
      style={themedStyles.row}
    >
      <Pressable
        android_ripple={{
          color: rgbaToken(colors.overlay.scrimRgb, 0.12),
        }}
        accessibilityLabel={
          canPlay
            ? t("podcast:playlists.playFromTop", { name: playlist.name })
            : t("podcast:playlists.noEpisodes", { name: playlist.name })
        }
        accessibilityRole="button"
        accessibilityState={{ disabled: !canPlay || isPlaybackDisabled }}
        disabled={!canPlay || isPlaybackDisabled}
        hitSlop={4}
        onPress={(event) => {
          event?.stopPropagation();
          onPlayFromTop(playlist);
        }}
        style={[
          themedStyles.coverButton,
          !canPlay ? themedStyles.disabled : null,
        ]}
      >
        <PlaylistCoverStack
          coverImageUrls={visibleCoverUrls}
          isPlaying={isPlaying}
        />
      </Pressable>

      <View style={themedStyles.nameArea}>
        <Pressable
          accessibilityLabel={t("podcast:playlists.open", {
            name: playlist.name,
          })}
          accessibilityRole="button"
          hitSlop={4}
          onPressIn={(event) => event?.stopPropagation()}
          onPress={(event) => {
            event?.stopPropagation();
            onOpenPlaylist(playlist);
          }}
          style={themedStyles.nameButton}
        >
          <Text
            className="text-text-secondary text-base font-semibold"
            numberOfLines={1}
          >
            {playlist.name}
          </Text>
        </Pressable>
      </View>

      <View style={themedStyles.countArea}>
        <Text style={themedStyles.count}>
          {formatter.formatNumber(episodeCount)}
        </Text>
        <Text style={themedStyles.countLabel}>
          {t("podcast:playlists.episodeLabel", { count: episodeCount })}
        </Text>
      </View>

      {onDeletePlaylist ? (
        <Pressable
          accessibilityLabel={deleteLabel}
          accessibilityRole="button"
          accessibilityState={{ disabled: isDeleting }}
          disabled={isDeleting}
          hitSlop={4}
          onPress={(event) => void handleDeletePress(event)}
          style={themedStyles.deleteButton}
        >
          {isDeleting ? (
            <ActivityIndicator color={colors.status.error} size="small" />
          ) : (
            <X size={17} color={colors.text.muted} />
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
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [frontCover, middleCover, backCover] = coverImageUrls;
  const coverCount = coverImageUrls.length;

  if (!frontCover) {
    return (
      <View style={themedStyles.coverFallback}>
        {isPlaying ? (
          <ActivityIndicator color={colors.text.muted} size="small" />
        ) : (
          <Play size={18} color={colors.text.muted} />
        )}
      </View>
    );
  }

  return (
    <View style={themedStyles.coverStack}>
      {backCover ? (
        <View style={[themedStyles.coverLayer, themedStyles.coverBack]}>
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
            themedStyles.coverLayer,
            coverCount === 2
              ? themedStyles.coverTwoBack
              : themedStyles.coverMiddle,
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
          themedStyles.coverLayer,
          coverCount === 1
            ? themedStyles.coverSingle
            : coverCount === 2
              ? themedStyles.coverTwoFront
              : themedStyles.coverFront,
        ]}
      >
        <PodcastArtworkImage
          className="h-full w-full"
          fallbackIconSize={14}
          testID={`playlist-cover-${frontCover}`}
          uri={frontCover}
        />
        <View style={themedStyles.coverOverlay}>
          {isPlaying ? (
            <ActivityIndicator color={colors.text.inverse} size="small" />
          ) : (
            <Play size={15} color={colors.text.inverse} />
          )}
        </View>
      </View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  row: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.5),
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
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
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
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.34),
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
    borderStartColor: colors.border.subtle,
    borderStartWidth: StyleSheet.hairlineWidth,
    minWidth: 54,
    paddingStart: 10,
  },
  count: {
    color: colors.text.secondary,
    fontFamily: "monospace",
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 19,
  },
  countLabel: {
    color: colors.text.muted,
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
}));
