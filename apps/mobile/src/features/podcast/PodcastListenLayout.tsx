import { useMemo, type ReactElement, type ReactNode, type Ref } from "react";
import {
  Text,
  TouchableOpacity,
  ScrollView,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type ViewProps,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { type AnimatedProps } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { ChevronDown, SkipBack, SkipForward } from "lucide-react-native";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { spacingTokens } from "../../styles/tokens";
import {
  useMobileTheme,
  createThemedStyles,
  useThemedStyles,
} from "../../theme";
import {
  getPodcastPlayerArtworkSize,
  PODCAST_PLAYER_ARTWORK_BORDER_WIDTH,
  PODCAST_PLAYER_ARTWORK_FACE_RADIUS,
  PODCAST_PLAYER_ARTWORK_FRAME_RADIUS,
} from "./playerLayout";

function PodcastCollapseSwipe({
  children,
  onSwipeToCollapse,
}: {
  children: ReactElement;
  onSwipeToCollapse?: () => void;
}) {
  const swipe = useMemo(() => {
    if (!onSwipeToCollapse) return null;

    return Gesture.Pan()
      .maxPointers(1)
      .activeOffsetY(12)
      .failOffsetY(-12)
      .failOffsetX([-18, 18])
      .onEnd(({ translationX, translationY, velocityY }, success) => {
        // Commit a deliberate pull or flick, then reuse the chevron's transition.
        if (
          success &&
          translationY > Math.abs(translationX) &&
          (translationY >= 56 || (translationY >= 24 && velocityY >= 600))
        ) {
          scheduleOnRN(onSwipeToCollapse);
        }
      });
  }, [onSwipeToCollapse]);

  return swipe ? (
    <GestureDetector gesture={swipe}>{children}</GestureDetector>
  ) : (
    children
  );
}

// Shared presentation for normal listening, independent of Podcast stores/routes.
export function PodcastListenHeader({
  onCollapse,
  onSwipeToCollapse,
  collapseLabel,
  status,
}: {
  onCollapse: () => void;
  onSwipeToCollapse?: () => void;
  collapseLabel: string;
  status: ReactNode;
}) {
  const { colors } = useMobileTheme();
  return (
    <PodcastCollapseSwipe onSwipeToCollapse={onSwipeToCollapse}>
      <View className="p-4 flex-row justify-between items-center">
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={collapseLabel}
          onPress={onCollapse}
          hitSlop={12}
        >
          <ChevronDown color={colors.text.primary} size={30} />
        </TouchableOpacity>
        {status}
        <View className="h-6 w-6" />
      </View>
    </PodcastCollapseSwipe>
  );
}
export function PodcastSkipButton({
  direction,
  label,
  onPress,
}: {
  direction: "back" | "forward";
  label: string;
  onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const s = useThemedStyles(styles);
  const Icon = direction === "back" ? SkipBack : SkipForward;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={s.skipButton}
    >
      <Icon color={colors.text.primary} size={32} />
    </TouchableOpacity>
  );
}
export function PodcastArtworkTitleStage({
  artwork,
  artworkRef,
  onArtworkLayout,
  artworkVisibilityStyle,
  artworkAspectRatio = 1,
  artworkViewport,
  title,
  subtitle,
  onTitlePress,
  titleLabel,
  onSwipeToCollapse,
}: {
  artwork: ReactNode;
  /** Measures the image face, excluding the decorative frame's border. */
  artworkRef?: Ref<View>;
  onArtworkLayout?: (event: LayoutChangeEvent) => void;
  artworkVisibilityStyle?: AnimatedProps<ViewProps>["style"];
  artworkAspectRatio?: number;
  /** The surrounding viewport when the player is embedded instead of full-screen. */
  artworkViewport?: { width: number; height: number };
  title: string;
  subtitle: string;
  onTitlePress?: () => void;
  titleLabel?: string;
  onSwipeToCollapse?: () => void;
}) {
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const s = useThemedStyles(styles);
  const window = useWindowDimensions();
  const size = getPodcastPlayerArtworkSize(artworkViewport ?? window);
  const safeArtworkAspectRatio =
    Number.isFinite(artworkAspectRatio) && artworkAspectRatio > 0
      ? artworkAspectRatio
      : 1;
  const artworkDimensions =
    safeArtworkAspectRatio <= 1
      ? { height: size, width: size * safeArtworkAspectRatio }
      : { height: size / safeArtworkAspectRatio, width: size };
  const identity = (
    <>
      <Text
        className="text-text-primary text-2xl font-bold font-serif text-center mb-2"
        numberOfLines={3}
      >
        {title}
      </Text>
      <Text
        className="text-text-secondary text-sm text-center"
        numberOfLines={1}
      >
        {subtitle}
      </Text>
    </>
  );
  return (
    <>
      <PodcastCollapseSwipe onSwipeToCollapse={onSwipeToCollapse}>
        <Animated.View
          onLayout={onArtworkLayout}
          collapsable={false}
          testID="normal-player-artwork"
          className="bg-surface-card shadow-xl mb-8 overflow-hidden"
          style={[
            s.artworkFrame,
            STYLE_BORDER_DEFAULT,
            artworkDimensions,
            artworkVisibilityStyle,
          ]}
        >
          <View
            ref={artworkRef}
            collapsable={false}
            testID="normal-player-artwork-face"
            style={s.artworkFace}
          >
            {artwork}
          </View>
        </Animated.View>
      </PodcastCollapseSwipe>
      {onTitlePress ? (
        <TouchableOpacity
          className="w-full mb-8"
          onPress={onTitlePress}
          accessibilityRole="button"
          accessibilityLabel={titleLabel}
        >
          {identity}
        </TouchableOpacity>
      ) : (
        <View className="w-full mb-8">{identity}</View>
      )}
    </>
  );
}
export function PodcastPlaybackTransport({
  children,
}: {
  children: ReactNode;
}) {
  const s = useThemedStyles(styles);
  return <View style={s.transport}>{children}</View>;
}
export function PodcastListenBody({
  stage,
  actions,
  progress,
  transport,
  liveCaptionsVisible = false,
  wideActions = false,
  bottomAligned = false,
  bottomInset = 0,
}: {
  stage: ReactNode;
  actions: ReactNode;
  progress: ReactNode;
  transport: ReactNode;
  liveCaptionsVisible?: boolean;
  wideActions?: boolean;
  bottomAligned?: boolean;
  /** Keep controls above the safe area without clipping their shadow there. */
  bottomInset?: number;
}) {
  const s = useThemedStyles(styles);
  const isBottomAligned = bottomAligned && !liveCaptionsVisible;
  const content = (
    <>
      {stage}
      {isBottomAligned ? <View style={s.stageSpacing} /> : null}
      <View
        className={wideActions ? "self-stretch mb-6" : "w-full mb-6"}
        style={wideActions ? s.wideActions : undefined}
      >
        <ScrollView
          horizontal
          bounces={false}
          overScrollMode="never"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            s.actionRow,
            wideActions && s.centeredActions,
          ]}
          style={s.actionScroller}
        >
          {actions}
        </ScrollView>
      </View>
      {progress}
      <PodcastPlaybackTransport>{transport}</PodcastPlaybackTransport>
    </>
  );
  if (isBottomAligned) {
    return (
      <ScrollView
        testID="normal-player-body"
        style={s.bodyScroll}
        contentContainerStyle={[
          s.bottomAlignedBody,
          { paddingBottom: spacingTokens.md + bottomInset },
        ]}
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
      >
        {content}
      </ScrollView>
    );
  }
  return (
    <View
      testID="normal-player-body"
      className={`flex-1 items-center px-8 ${liveCaptionsVisible ? "justify-start pb-2" : "justify-center"}`}
    >
      {content}
    </View>
  );
}
const styles = createThemedStyles(() => ({
  artworkFrame: {
    borderRadius: PODCAST_PLAYER_ARTWORK_FRAME_RADIUS,
    borderWidth: PODCAST_PLAYER_ARTWORK_BORDER_WIDTH,
  },
  artworkFace: {
    flex: 1,
    borderRadius: PODCAST_PLAYER_ARTWORK_FACE_RADIUS,
    overflow: "hidden",
  },
  bodyScroll: { flex: 1 },
  bottomAlignedBody: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: 32,
    paddingTop: spacingTokens.md,
  },
  // Use only free space so the lift cannot add scrolling on a short screen.
  stageSpacing: { flexBasis: 0, flexGrow: 1, maxHeight: spacingTokens.xxl },
  actionRow: { flexDirection: "row", gap: 6, paddingLeft: 1, paddingRight: 1 },
  actionScroller: { width: "100%", overflow: "hidden" },
  // The audiobook controls may use more width than the artwork/seek rail.
  // Keep natural label widths and let longer translations scroll, never wrap.
  wideActions: { marginHorizontal: -20 },
  centeredActions: { flexGrow: 1, justifyContent: "center" },
  skipButton: {
    width: 56,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 28,
  },
  transport: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    columnGap: 40,
  },
}));
