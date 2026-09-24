import { memo, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
} from "react-native";
import { ListMusic, Play, Trash2 } from "lucide-react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { StyledPressable } from "../../components/ui/StyledPressable";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { rgbaToken } from "../../styles/tokens";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

interface PodcastPlaylistCardProps {
  coverImageUrls?: string[];
  isDeleteVisible: boolean;
  onShowDelete: (playlist: PodcastPlaylist) => void;
  onDismissDelete: () => void;
  isPlaybackDisabled: boolean;
  isPlaying: boolean;
  onDeletePlaylist?: (playlist: PodcastPlaylist) => Promise<void> | void;
  onOpenPlaylist: (playlist: PodcastPlaylist) => void;
  onPlayFromTop: (playlist: PodcastPlaylist) => void;
  playlist: PodcastPlaylist;
}

export const PodcastPlaylistCard = memo(function PodcastPlaylistCard({
  coverImageUrls = [],
  isDeleteVisible,
  onShowDelete,
  onDismissDelete,
  isPlaybackDisabled,
  isPlaying,
  onDeletePlaylist,
  onOpenPlaylist,
  onPlayFromTop,
  playlist,
}: PodcastPlaylistCardProps) {
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const [isDeleting, setIsDeleting] = useState(false);
  const episodeCount = playlist.items.length;
  const canPlay = episodeCount > 0;
  const playbackDisabled = !canPlay || isPlaybackDisabled || isPlaying;
  const visibleCoverUrls = [...new Set(coverImageUrls.map((url) => url.trim()))]
    .filter(Boolean)
    .slice(0, 3);

  const handleDeletePress = async () => {
    if (!onDeletePlaylist || isDeleting) return;

    const confirmed = await confirmNativeDialog({
      title: describeMessage("podcast:playlists.deleteConfirmTitle", {
        name: playlist.name,
      }),
      message: describeMessage("podcast:playlists.deleteConfirmMessage"),
      confirmLabel: describeMessage("common:actions.delete"),
      role: "destructive",
    });
    if (!confirmed) {
      onDismissDelete();
      return;
    }

    try {
      setIsDeleting(true);
      await onDeletePlaylist(playlist);
    } finally {
      setIsDeleting(false);
      onDismissDelete();
    }
  };

  const handleOpenPress = () => {
    onDismissDelete();
    if (!isDeleteVisible) onOpenPlaylist(playlist);
  };
  const handleLongPress = onDeletePlaylist
    ? () => onShowDelete(playlist)
    : undefined;
  const deleteAccessibilityActions = onDeletePlaylist
    ? [
        {
          name: "longpress" as const,
          label: t("podcast:actions.deletePlaylist", { title: playlist.name }),
        },
      ]
    : undefined;
  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "longpress") handleLongPress?.();
  };

  const deleteLabel = t(
    isDeleting
      ? "podcast:playlists.deleting"
      : "podcast:actions.deletePlaylist",
    { name: playlist.name, title: playlist.name },
  );

  return (
    <View testID={`playlist-card-${playlist.id}`} style={themedStyles.card}>
      <View style={themedStyles.coverStage}>
        <StyledPressable
          accessibilityLabel={playlist.name}
          accessibilityHint={t("podcast:playlists.open", {
            name: playlist.name,
          })}
          accessibilityRole="button"
          accessibilityActions={deleteAccessibilityActions}
          onAccessibilityAction={handleAccessibilityAction}
          onLongPress={handleLongPress}
          onPress={handleOpenPress}
          style={({ pressed }) => [
            themedStyles.coverButton,
            pressed ? themedStyles.pressed : null,
          ]}
        >
          <PlaylistCoverStack coverImageUrls={visibleCoverUrls} />
        </StyledPressable>

        <StyledPressable
          accessibilityLabel={t(
            canPlay
              ? "podcast:playlists.playFromTop"
              : "podcast:playlists.noEpisodes",
            { name: playlist.name },
          )}
          accessibilityRole="button"
          accessibilityState={{ disabled: playbackDisabled, busy: isPlaying }}
          disabled={playbackDisabled}
          onPress={() => {
            onDismissDelete();
            onPlayFromTop(playlist);
          }}
          style={({ pressed }) => [
            themedStyles.coverAction,
            themedStyles.playButton,
            playbackDisabled && !isPlaying ? themedStyles.disabled : null,
            pressed ? themedStyles.pressed : null,
          ]}
        >
          <View pointerEvents="none" style={themedStyles.playGlyph}>
            {isPlaying ? (
              <ActivityIndicator color={colors.text.inverse} size="small" />
            ) : (
              <Play
                size={15}
                color={colors.text.inverse}
                fill={colors.text.inverse}
              />
            )}
          </View>
        </StyledPressable>

        {onDeletePlaylist && (isDeleteVisible || isDeleting) ? (
          <StyledPressable
            accessibilityLabel={deleteLabel}
            accessibilityRole="button"
            accessibilityState={{ disabled: isDeleting, busy: isDeleting }}
            disabled={isDeleting}
            onPress={() => void handleDeletePress()}
            style={({ pressed }) => [
              themedStyles.coverAction,
              themedStyles.deleteButton,
              pressed ? themedStyles.pressed : null,
            ]}
          >
            <View pointerEvents="none" style={themedStyles.deleteGlyph}>
              {isDeleting ? (
                <ActivityIndicator color={colors.status.error} size="small" />
              ) : (
                <Trash2 size={16} color={colors.status.error} />
              )}
            </View>
          </StyledPressable>
        ) : null}
      </View>

      <StyledPressable
        accessibilityLabel={t("podcast:playlists.open", {
          name: playlist.name,
        })}
        accessibilityRole="button"
        accessibilityActions={deleteAccessibilityActions}
        onAccessibilityAction={handleAccessibilityAction}
        onLongPress={handleLongPress}
        onPress={handleOpenPress}
        style={({ pressed }) => [
          themedStyles.nameButton,
          pressed ? themedStyles.pressed : null,
        ]}
      >
        <Text style={themedStyles.name} numberOfLines={2}>
          {playlist.name}
        </Text>
        <Text style={themedStyles.count}>
          {t("podcast:counts.episode", {
            count: episodeCount,
            formattedCount: formatter.formatNumber(episodeCount),
          })}
        </Text>
      </StyledPressable>
    </View>
  );
});

function PlaylistCoverStack({ coverImageUrls }: { coverImageUrls: string[] }) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [frontCover, middleCover, backCover] = coverImageUrls;
  const coverCount = coverImageUrls.length;

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={themedStyles.coverStack}
    >
      {backCover ? (
        <View style={[themedStyles.coverLayer, themedStyles.coverBack]}>
          <PodcastArtworkImage
            style={themedStyles.artwork}
            fallbackIconSize={28}
            testID={`playlist-cover-${backCover}`}
            uri={backCover}
          />
        </View>
      ) : null}
      {middleCover ? (
        <View
          style={[
            themedStyles.coverLayer,
            coverCount === 2 ? themedStyles.coverTwoBack : null,
          ]}
        >
          <PodcastArtworkImage
            style={themedStyles.artwork}
            fallbackIconSize={28}
            testID={`playlist-cover-${middleCover}`}
            uri={middleCover}
          />
        </View>
      ) : null}
      {frontCover ? (
        <View
          key="artwork"
          style={[
            themedStyles.coverLayer,
            coverCount === 2
              ? themedStyles.coverTwoFront
              : coverCount === 3
                ? themedStyles.coverFront
                : null,
          ]}
        >
          <PodcastArtworkImage
            style={themedStyles.artwork}
            fallbackIconSize={28}
            testID={`playlist-cover-${frontCover}`}
            uri={frontCover}
          />
        </View>
      ) : (
        <View
          key="placeholder"
          testID="playlist-cover-placeholder"
          style={[themedStyles.coverLayer, themedStyles.coverFallback]}
        >
          <ListMusic size={32} color={colors.text.muted} />
        </View>
      )}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  card: {
    alignItems: "center",
    paddingTop: 16,
    paddingBottom: 24,
    width: "49%",
  },
  coverStage: {
    aspectRatio: 1,
    marginBottom: 8,
    maxWidth: 184,
    width: "80%",
  },
  coverButton: {
    ...StyleSheet.absoluteFill,
    borderRadius: 12,
  },
  pressed: {
    opacity: 0.75,
  },
  disabled: {
    opacity: 0.45,
  },
  coverStack: {
    flex: 1,
  },
  coverLayer: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.surface.raisedRgb, 1),
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: colors.text.primary,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 5,
    elevation: 2,
    transformOrigin: "center bottom",
  },
  coverFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  artwork: {
    borderRadius: 11,
    height: "100%",
    width: "100%",
  },
  coverBack: {
    transform: [{ translateX: 2 }, { rotate: "6deg" }] as const,
  },
  coverFront: {
    transform: [{ translateX: -2 }, { rotate: "-6deg" }] as const,
  },
  coverTwoBack: {
    transform: [{ translateX: 3 }, { rotate: "5deg" }] as const,
  },
  coverTwoFront: {
    transform: [{ translateX: -3 }, { rotate: "-5deg" }] as const,
  },
  coverAction: {
    alignItems: "center",
    end: 0,
    height: 44,
    justifyContent: "center",
    position: "absolute",
    width: 44,
    zIndex: 1,
  },
  playGlyph: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.8),
    borderColor: rgbaToken(colors.surface.cardRgb, 0.32),
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  deleteGlyph: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderColor: rgbaToken(colors.status.errorRgb, 0.35),
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  playButton: {
    bottom: 0,
  },
  deleteButton: {
    top: 0,
  },
  nameButton: {
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 4,
    width: "100%",
  },
  name: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
    textAlign: "center",
  },
  count: {
    color: colors.text.muted,
    fontSize: 11,
    marginTop: 4,
    textAlign: "center",
  },
}));
