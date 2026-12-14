import type { ComponentProps, ReactNode } from "react";
import { Text, View } from "react-native";
import { ListMusic } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatDuration } from "@lumoralingo/shared";

import { useMobileTheme } from "../../theme/mobileThemeContext";
import {
  PodcastActionButton,
  PodcastArtworkTitleStage,
  PodcastListenBody,
  PodcastListenHeader,
  PlaybackButtons,
  PlaybackTimeline,
  type PlaybackAction,
} from "../podcast/PodcastListenLayout";
import { episodeActionIconSize } from "../podcast/PodcastControlIcons";
import { FullPlayerSurface, useFullPlayerCover } from "./PlayerCoverTransition";

type Cover = {
  mediaKey: string;
  artworkUrl?: string | null;
  artworkAspectRatio?: number;
  title: string;
  subtitle?: string;
  renderArtwork: (onDisplay: () => void) => ReactNode;
};

function NowPlayingArtwork({
  mediaKey,
  artworkUrl,
  renderArtwork,
  ...stage
}: Cover & { artworkHeightBudget: number; onSwipeToCollapse?: () => void }) {
  const { onArtworkDisplay, ...transition } = useFullPlayerCover(
    mediaKey,
    artworkUrl,
  );
  return (
    <PodcastArtworkTitleStage
      {...stage}
      {...transition}
      fullWidth
      artwork={renderArtwork(onArtworkDisplay)}
    />
  );
}

type Playback = ComponentProps<typeof PodcastListenBody>;
type NowPlayingProps = ComponentProps<typeof PodcastListenHeader> &
  Pick<Playback, "actions" | "progress"> & {
    transport: ComponentProps<typeof PlaybackButtons>;
    cover: Cover;
    liveStage?: ReactNode;
    tools: NonNullable<Playback["tools"]>;
    children?: ReactNode;
  };

/** The two sources share the player frame and choose their action order. */
export function NowPlayingLayout({
  cover,
  liveStage,
  actions,
  progress,
  transport,
  tools,
  children,
  ...header
}: NowPlayingProps) {
  const { surfaces } = useMobileTheme();
  // Root insets keep the prepared cover pose identical before and after focus.
  const insets = useSafeAreaInsets();
  return (
    <FullPlayerSurface>
      <View
        className="flex-1 bg-surface-canvas"
        style={[
          surfaces.page,
          {
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
      >
        <PodcastListenHeader {...header} />
        <PodcastListenBody
          pinPlayback
          liveCaptionsVisible={Boolean(liveStage)}
          stage={(artworkHeightBudget) =>
            liveStage ?? (
              <NowPlayingArtwork
                {...cover}
                artworkHeightBudget={artworkHeightBudget}
                onSwipeToCollapse={header.onSwipeToCollapse}
              />
            )
          }
          tools={tools}
          actions={actions}
          progress={progress}
          transport={<PlaybackButtons {...transport} />}
        />
        {children}
      </View>
    </FullPlayerSurface>
  );
}

export function NowPlayingListButton({
  label,
  accessibilityLabel = label,
  onPress,
}: PlaybackAction & { accessibilityLabel?: string }) {
  const { colors } = useMobileTheme();
  return (
    <PodcastActionButton
      label={label}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
    >
      <ListMusic color={colors.text.muted} size={episodeActionIconSize} />
    </PodcastActionButton>
  );
}

export function NowPlayingStatus({ children }: { children: string }) {
  return (
    <Text
      accessibilityLiveRegion="polite"
      className="text-text-muted text-xs font-bold tracking-widest"
      numberOfLines={1}
    >
      {children}
    </Text>
  );
}

export function NowPlayingTimeline({
  positionMillis,
  durationMillis,
  children,
}: {
  positionMillis: number;
  durationMillis: number;
  children: ReactNode;
}) {
  return (
    <PlaybackTimeline
      elapsed={formatDuration(positionMillis / 60000)}
      end={formatDuration(Math.max(0, durationMillis - positionMillis) / 60000)}
    >
      {children}
    </PlaybackTimeline>
  );
}
