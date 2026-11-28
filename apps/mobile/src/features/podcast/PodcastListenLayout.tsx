import {
  useCallback,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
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

const STAGE_GAP = 28;
const STAGE_SIDE_PADDING = 32;
const MIN_ARTWORK_HEIGHT = 96;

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
  artworkHeightBudget,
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
  /** Available stage height after the fixed header, actions and playback footer. */
  artworkHeightBudget?: number;
  title: string;
  subtitle?: string;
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
  const [identityHeight, setIdentityHeight] = useState(0);
  const onIdentityLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setIdentityHeight(nativeEvent.layout.height);
  }, []);
  const preferredHeight = size / Math.max(1, safeArtworkAspectRatio);
  // The title measures independently of the cover, so changing cover size
  // can't feed back into its own budget. If even a small cover doesn't fit,
  // the stage still scrolls without moving the playback controls.
  const artworkHeight =
    artworkHeightBudget === undefined
      ? preferredHeight
      : Math.min(
          preferredHeight,
          Math.max(
            MIN_ARTWORK_HEIGHT,
            artworkHeightBudget - identityHeight - 2 * STAGE_GAP,
          ),
        );
  const identityLayout =
    artworkHeightBudget === undefined ? undefined : onIdentityLayout;
  const identity = (
    <>
      <Text
        className="text-text-primary text-2xl font-bold font-serif text-center"
        numberOfLines={3}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text
          className="text-text-secondary text-sm text-center mt-2"
          numberOfLines={1}
        >
          {subtitle}
        </Text>
      ) : null}
    </>
  );
  return (
    <>
      <PodcastCollapseSwipe onSwipeToCollapse={onSwipeToCollapse}>
        <Animated.View
          onLayout={onArtworkLayout}
          collapsable={false}
          testID="normal-player-artwork"
          className="bg-surface-card shadow-xl overflow-hidden"
          style={[
            s.artworkFrame,
            STYLE_BORDER_DEFAULT,
            {
              height: artworkHeight,
              width: artworkHeight * safeArtworkAspectRatio,
            },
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
          style={s.identity}
          onLayout={identityLayout}
          onPress={onTitlePress}
          accessibilityRole="button"
          accessibilityLabel={titleLabel}
        >
          {identity}
        </TouchableOpacity>
      ) : (
        <View style={s.identity} onLayout={identityLayout}>
          {identity}
        </View>
      )}
    </>
  );
}
export function PodcastPlaybackTransport({
  children,
  fitWidth = false,
}: {
  children: ReactNode;
  fitWidth?: boolean;
}) {
  const s = useThemedStyles(styles);
  return (
    <View style={[s.transport, fitWidth && s.fittedTransport]}>{children}</View>
  );
}
export function PodcastListenBody({
  stage,
  actions,
  progress,
  transport,
  liveCaptionsVisible = false,
  wideActions = false,
  pinPlayback = false,
}: {
  stage: ReactNode | ((artworkHeightBudget: number) => ReactNode);
  actions: ReactNode;
  progress: ReactNode;
  transport: ReactNode;
  liveCaptionsVisible?: boolean;
  wideActions?: boolean;
  /** Full-screen callers provide the safe-area frame; only the stage scrolls. */
  pinPlayback?: boolean;
}) {
  const s = useThemedStyles(styles);
  const [stageHeight, setStageHeight] = useState(Infinity);
  const onStageLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setStageHeight(Math.max(0, nativeEvent.layout.height - spacingTokens.md));
  }, []);
  const stageContent = typeof stage === "function" ? stage(stageHeight) : stage;
  const playbackControls = (
    <>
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
      <PodcastPlaybackTransport fitWidth={pinPlayback}>
        {transport}
      </PodcastPlaybackTransport>
    </>
  );
  if (pinPlayback) {
    return (
      <View testID="normal-player-body" style={s.stageViewport}>
        {liveCaptionsVisible ? (
          <View style={[s.stageViewport, s.liveStage]}>{stageContent}</View>
        ) : (
          <ScrollView
            testID="normal-player-stage-scroll"
            style={s.stageViewport}
            contentContainerStyle={s.scrollStage}
            contentInsetAdjustmentBehavior="never"
            showsVerticalScrollIndicator={false}
            onLayout={onStageLayout}
          >
            {stageContent}
            <View style={s.stageSpacing} />
          </ScrollView>
        )}
        <View testID="normal-player-footer" style={s.playbackFooter}>
          {playbackControls}
        </View>
      </View>
    );
  }
  return (
    <View
      testID="normal-player-body"
      className={`flex-1 items-center px-8 ${liveCaptionsVisible ? "justify-start pb-2" : "justify-center"}`}
    >
      {stageContent}
      {playbackControls}
    </View>
  );
}
const styles = createThemedStyles(() => ({
  artworkFrame: {
    borderRadius: PODCAST_PLAYER_ARTWORK_FRAME_RADIUS,
    borderWidth: PODCAST_PLAYER_ARTWORK_BORDER_WIDTH,
    marginBottom: STAGE_GAP,
  },
  identity: { width: "100%", marginBottom: STAGE_GAP },
  artworkFace: {
    flex: 1,
    borderRadius: PODCAST_PLAYER_ARTWORK_FACE_RADIUS,
    overflow: "hidden",
  },
  stageViewport: { flex: 1, minHeight: 0 },
  scrollStage: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: STAGE_SIDE_PADDING,
    paddingTop: spacingTokens.md,
  },
  liveStage: { paddingHorizontal: STAGE_SIDE_PADDING },
  playbackFooter: {
    flexShrink: 0,
    alignItems: "center",
    paddingHorizontal: STAGE_SIDE_PADDING,
    paddingBottom: spacingTokens.md,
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
  // Distribute only the space left over after the three fixed-size touch targets.
  fittedTransport: {
    maxWidth: 312,
    columnGap: 0,
    justifyContent: "space-around",
  },
}));
