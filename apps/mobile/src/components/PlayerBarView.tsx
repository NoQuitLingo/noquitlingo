import {
  ActivityIndicator,
  Image,
  Pressable,
  Text,
  TouchableOpacity,
  View,
  type ImageSourcePropType,
} from "react-native";
import { ListMusic, Music, Pause, Play, X } from "lucide-react-native";

import {
  STYLE_PLAYER_COVER_FALLBACK,
  STYLE_PLAYER_FLOATING_SURFACE,
  STYLE_PLAYER_PRIMARY_BUTTON,
} from "./podcast/podcastStyles";
import { colorTokens, rgbaToken } from "../styles/tokens";

const PLAYER_ICON_COLOR = colorTokens.text.inverse;
const PLAYER_SECONDARY_ICON_COLOR = colorTokens.text.muted;
const STYLE_COLLAPSED_PLAYER_SURFACE = {
  ...STYLE_PLAYER_FLOATING_SURFACE,
  backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.94),
};

export type PlayerBarViewProps = {
  title: string;
  artworkSource?: ImageSourcePropType;
  durationSeconds?: number | null;
  isPlaying: boolean;
  isLoading: boolean;
  hasPlaybackError?: boolean;
  canRetryPlaybackError?: boolean;
  shouldPauseOnToggle: boolean;
  bottomClassName?: string;
  bottomOffset?: number;
  onPress: () => void;
  onTogglePlay: () => void;
  onOpenCurrentList: () => void;
  onClose: () => void;
};

export function PlayerBarView({
  title,
  artworkSource,
  durationSeconds,
  isPlaying,
  isLoading,
  hasPlaybackError = false,
  canRetryPlaybackError = true,
  shouldPauseOnToggle,
  bottomClassName = "bottom-6",
  bottomOffset,
  onPress,
  onTogglePlay,
  onOpenCurrentList,
  onClose,
}: PlayerBarViewProps) {
  const playbackLabel = hasPlaybackError
    ? canRetryPlaybackError
      ? "Playback interrupted"
      : "Playback unavailable"
    : isLoading
      ? "Loading"
      : isPlaying
        ? "Playing"
        : "Paused";
  const durationMinutes = Math.floor(durationSeconds ? durationSeconds / 60 : 0);

  return (
    <View
      className={`absolute ${bottomOffset === undefined ? bottomClassName : ""} left-0 right-0 px-3 z-50`}
      style={bottomOffset === undefined ? undefined : { bottom: bottomOffset }}
    >
      <View
        className="border rounded-2xl p-2 flex-row items-center"
        style={STYLE_COLLAPSED_PLAYER_SURFACE}
      >
        <Pressable
          onPress={onPress}
          className="flex-1 flex-row items-center mr-2"
          accessibilityRole="button"
          accessibilityLabel="Open podcast player"
        >
          {artworkSource ? (
            <Image
              source={artworkSource}
              resizeMode="cover"
              className="w-10 h-10 rounded-md mr-3"
            />
          ) : (
            <View
              className="w-10 h-10 rounded-md mr-3 items-center justify-center"
              style={STYLE_PLAYER_COVER_FALLBACK}
            >
              <Music size={16} color={PLAYER_SECONDARY_ICON_COLOR} />
            </View>
          )}

          <View className="flex-1">
            <Text
              className="text-text-primary text-xs font-bold font-sans"
              numberOfLines={1}
            >
              {title}
            </Text>
            <Text
              className="text-action-primary-bg text-[10px] font-mono"
              numberOfLines={1}
            >
              {playbackLabel} • {durationMinutes}m
            </Text>
          </View>
        </Pressable>

        {hasPlaybackError && !canRetryPlaybackError ? null : (
          <TouchableOpacity
            onPress={onTogglePlay}
            accessibilityRole="button"
            accessibilityLabel={
              hasPlaybackError
                ? "Retry podcast"
                : shouldPauseOnToggle
                  ? "Pause podcast"
                  : "Resume podcast"
            }
            accessibilityState={{ busy: isLoading }}
            className="w-8 h-8 rounded-full items-center justify-center mr-2"
            style={STYLE_PLAYER_PRIMARY_BUTTON}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={PLAYER_ICON_COLOR} />
            ) : isPlaying ? (
              <Pause size={16} color={PLAYER_ICON_COLOR} fill={PLAYER_ICON_COLOR} />
            ) : (
              <Play
                size={16}
                color={PLAYER_ICON_COLOR}
                fill={PLAYER_ICON_COLOR}
                className="ml-0.5"
              />
            )}
          </TouchableOpacity>
        )}

        <TouchableOpacity
          onPress={onOpenCurrentList}
          accessibilityRole="button"
          accessibilityLabel="Open current podcast list"
          hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
          className="w-8 h-8 rounded-full items-center justify-center mr-2 bg-surface-canvas"
        >
          <ListMusic size={16} color={PLAYER_SECONDARY_ICON_COLOR} />
        </TouchableOpacity>

        <TouchableOpacity
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close podcast mini player"
          hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
          className="p-1"
        >
          <X size={16} color={PLAYER_SECONDARY_ICON_COLOR} />
        </TouchableOpacity>
      </View>
    </View>
  );
}
