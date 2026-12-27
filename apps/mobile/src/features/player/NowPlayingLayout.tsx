import type { ComponentProps, ReactNode } from "react";
import { Platform, View } from "react-native";
import { LayoutText as Text } from "../../components/ui/ChromeText";
import { ListMusic } from "lucide-react-native";
import { useModalFrame } from "../../components/ui/modalLayout";
import { formatDuration } from "@noquitlingo/shared";

import {
  getSafeSidePadding,
  PlayerWindow,
  useMobileWindowInsets,
  useUploadClearance,
} from "../../lib/mobileWindowInsets";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import {
  PodcastActionButton,
  PodcastArtworkTitleStage,
  PodcastListenBody,
  PodcastListenHeader,
  PlaybackIdentity,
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
}: Cover &
  Pick<
    ComponentProps<typeof PodcastArtworkTitleStage>,
    | "artworkHeightBudget"
    | "artworkViewport"
    | "onSwipeToCollapse"
    | "artworkOnly"
    | "compactIdentity"
    | "maxArtworkHeight"
  >) {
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
    shortActionRail?: boolean;
    tools: NonNullable<Playback["tools"]>;
    children?: ReactNode;
  };

/** The two sources share the player frame and choose their action order. */
export function NowPlayingLayout(props: NowPlayingProps) {
  const content = <NowPlayingContent {...props} />;
  return (
    <FullPlayerSurface>
      {Platform.OS === "ios" && !Platform.isPad ? (
        <PlayerWindow>{content}</PlayerWindow>
      ) : (
        content
      )}
    </FullPlayerSurface>
  );
}

// Measure where the surface is mounted. Behind a native sheet the route's
// safe-area provider can lag the window that already hosts the player.
function NowPlayingContent({
  cover,
  liveStage,
  shortActionRail,
  actions,
  progress,
  transport,
  tools,
  children,
  ...header
}: NowPlayingProps) {
  const { surfaces } = useMobileTheme();
  // Root insets keep the prepared cover pose identical before and after focus.
  const insets = useMobileWindowInsets();
  const { width, height, fontScale } = useModalFrame();
  const available = width - insets.left - insets.right;
  const side = Math.max(insets.left, insets.right);
  const ios = Platform.OS === "ios";
  const split = ios && width > height && available >= 544;
  // On an upright display the status cluster occupies one upper corner,
  // not an entire column. Keep the header and cover clear of that corner,
  // then centre the controls below it on the physical screen.
  const cornerStatus = ios && width < height && side > 0;
  const safeHeaderOnly = cornerStatus || (split && !liveStage && height >= 420);
  const bodyWidth = safeHeaderOnly ? width : available;
  const upload = useUploadClearance();
  const bottom = insets.bottom + (ios && upload ? upload + 20 : 0);
  const bodyHeight = height - insets.top - bottom;
  // On a short landscape phone keep the title with the cover, off the transport.
  const compactSplit = split && bodyHeight < 460;
  const compactIdentity =
    (compactSplit && (bodyHeight < 390 || fontScale > 1.15)) ||
    (ios && !split && bodyHeight < 620 && (upload > 0 || fontScale > 1.2));
  const roomy =
    // Keep the short audiobook rail centered even at larger text sizes.
    ios &&
    (fontScale <= 1.15 || shortActionRail) &&
    (split
      ? bodyWidth >= 658 && bodyHeight >= 412
      : bodyWidth >= 440 && bodyHeight >= 620);
  // A split or cropped pane must keep the title clear of the status corner.
  // An ordinary portrait player measures its cover in the scrollable stage.
  const fitArtwork =
    ios &&
    !liveStage &&
    (split || cornerStatus || (compactIdentity && bodyHeight >= 420));
  return (
    <View
      className="bg-surface-canvas"
      style={[
        surfaces.pageBackground,
        // Commit the stage, controls, status edge and embedded sheets
        // together. Flex alone can squash the old column before the split.
        ios && width > 0 && height > 0
          ? { width, height, alignSelf: "center" }
          : { flex: 1 },
        { paddingTop: insets.top, paddingBottom: bottom },
        !safeHeaderOnly && getSafeSidePadding(insets),
      ]}
    >
      <View
        style={
          safeHeaderOnly
            ? split
              ? { paddingHorizontal: side }
              : getSafeSidePadding(insets)
            : undefined
        }
      >
        <PodcastListenHeader {...header} />
      </View>
      <PodcastListenBody
        pinPlayback
        sideBySide={split}
        fitWidth={fitArtwork ? bodyWidth : undefined}
        roomy={roomy}
        playbackTitle={
          split && !compactSplit && !liveStage ? (
            <PlaybackIdentity
              title={cover.title}
              subtitle={cover.subtitle}
              compact={bodyHeight < 500 && fontScale > 1.45}
            />
          ) : null
        }
        liveCaptionsVisible={Boolean(liveStage)}
        stage={(artworkHeightBudget, artworkViewport) =>
          liveStage ? (
            <View
              style={[{ flex: 1 }, cornerStatus && getSafeSidePadding(insets)]}
            >
              {liveStage}
            </View>
          ) : (
            <NowPlayingArtwork
              {...cover}
              artworkOnly={split && !compactSplit}
              compactIdentity={compactIdentity}
              maxArtworkHeight={
                cornerStatus ? width - 2 * side - 12 : undefined
              }
              artworkHeightBudget={fitArtwork ? undefined : artworkHeightBudget}
              artworkViewport={artworkViewport}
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
      className="text-text-muted font-bold tracking-widest"
      style={{ fontSize: 10.5, lineHeight: 14, flexShrink: 1 }}
      numberOfLines={1}
      maxFontSizeMultiplier={1.8}
      adjustsFontSizeToFit
      minimumFontScale={0.75}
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
