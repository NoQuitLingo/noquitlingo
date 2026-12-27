import {
  useCallback,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  I18nManager,
  Platform,
  Pressable,
  TouchableOpacity,
  ScrollView,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type PressableProps,
  type ViewProps,
} from "react-native";
import { useModalFrame } from "../../components/ui/modalLayout";
import { LayoutText as Text } from "../../components/ui/ChromeText";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { type AnimatedProps } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { ChevronDown, SkipBack, SkipForward } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { ActionRail } from "../../components/ui/ActionRail";
import { rgbaToken, spacingTokens } from "../../styles/tokens";
import {
  useMobileTheme,
  createThemedStyles,
  useThemedStyles,
} from "../../theme";
import { PodcastPlaybackSpeedControl } from "./PodcastPlaybackSpeedControl";
import { getPodcastSpeedSteps } from "./playerControls";
import type { usePodcastPlayerAdjustment } from "./usePodcastPlayerAdjustment";
import {
  getPodcastPlayerArtworkSize,
  PODCAST_ACTION_OUTLINE,
  PODCAST_ACTION_MIN_WIDTH,
  PODCAST_ACTION_TARGET,
  PODCAST_FULL_COVER_RADIUS,
  PODCAST_FULL_COVER_MAX_SIZE,
  PODCAST_PLAYER_INSET,
  PODCAST_PLAYER_ARTWORK_BORDER_WIDTH,
  PODCAST_PLAYER_ARTWORK_FACE_RADIUS,
  PODCAST_PLAYER_ARTWORK_FRAME_RADIUS,
} from "./playerLayout";

const STAGE_GAP = 28;
const COVER_TITLE_GAP = 26;
const TITLE_ACTION_GAP = 22;
const STAGE_SIDE_PADDING = 32;
const MIN_ARTWORK_HEIGHT = 96;
// Keep the transport and its scrollable actions usable even on a short
// landscape display, with enough room for the cover and title beside them.
const MIN_PLAYBACK_WIDTH = 352;
const PLAYER_COLUMN = PODCAST_FULL_COVER_MAX_SIZE + 2 * PODCAST_PLAYER_INSET;
const WIDE_PLAYBACK_WIDTH = 432;

type StageViewport = { width: number; height: number };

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
export type PlaybackAction = { label: string; onPress: () => void };

export function PlaybackButtons({
  back,
  play,
  forward,
  seekDisabled,
}: {
  back: PlaybackAction;
  play: ReactNode;
  forward: PlaybackAction;
  seekDisabled?: boolean;
}) {
  return (
    <>
      <PodcastSkipButton direction="back" {...back} disabled={seekDisabled} />
      {play}
      <PodcastSkipButton
        direction="forward"
        {...forward}
        disabled={seekDisabled}
      />
    </>
  );
}

export function PodcastSkipButton({
  direction,
  label,
  onPress,
  disabled = false,
}: {
  direction: "back" | "forward";
  disabled?: boolean;
} & PlaybackAction) {
  const { colors } = useMobileTheme();
  const s = useThemedStyles(styles);
  const Icon = direction === "back" ? SkipBack : SkipForward;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={s.skipButton}
    >
      <Icon
        color={disabled ? colors.text.muted : colors.text.primary}
        size={32}
      />
    </TouchableOpacity>
  );
}
export function PlaybackIdentity({
  title,
  subtitle,
  compact = false,
}: {
  title: string;
  subtitle?: string;
  compact?: boolean;
}) {
  const s = useThemedStyles(styles);
  const { height, width } = useModalFrame();
  const bounded = Platform.OS === "ios" && (width > height || compact);
  return (
    <View style={s.playbackIdentity}>
      <Text
        style={s.fullTitle}
        numberOfLines={compact ? 1 : bounded ? 2 : 3}
        maxFontSizeMultiplier={compact ? 1.9 : bounded ? 2.2 : undefined}
        adjustsFontSizeToFit={compact}
        minimumFontScale={0.72}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text
          style={s.fullSubtitle}
          numberOfLines={1}
          maxFontSizeMultiplier={compact ? 1.7 : bounded ? 1.9 : undefined}
          adjustsFontSizeToFit={compact || bounded}
          minimumFontScale={0.75}
        >
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

export function PodcastArtworkTitleStage({
  artwork,
  artworkRef,
  onArtworkLayout,
  artworkVisibilityStyle,
  artworkAspectRatio = 1,
  fullWidth = false,
  artworkOnly = false,
  compactIdentity = false,
  maxArtworkHeight,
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
  fullWidth?: boolean;
  artworkOnly?: boolean;
  compactIdentity?: boolean;
  maxArtworkHeight?: number;
  /** Measured stage bounds when the window isn't the artwork's viewport. */
  artworkViewport?: StageViewport;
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
  const size = getPodcastPlayerArtworkSize(
    artworkViewport ?? window,
    fullWidth,
  );
  const stageGaps = fullWidth
    ? COVER_TITLE_GAP + TITLE_ACTION_GAP
    : 2 * STAGE_GAP;
  const safeArtworkAspectRatio =
    Number.isFinite(artworkAspectRatio) && artworkAspectRatio > 0
      ? artworkAspectRatio
      : 1;
  const [identityHeight, setIdentityHeight] = useState(0);
  const onIdentityLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setIdentityHeight(nativeEvent.layout.height);
  }, []);
  const preferredHeight = Math.max(
    0,
    Math.min(
      size / Math.max(1, safeArtworkAspectRatio),
      maxArtworkHeight ?? Infinity,
      fullWidth && artworkViewport ? artworkViewport.height : Infinity,
    ),
  );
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
            artworkHeightBudget -
              (artworkOnly ? 0 : identityHeight + stageGaps),
          ),
        );
  const identityLayout =
    artworkHeightBudget === undefined ? undefined : onIdentityLayout;
  const identityStyle = fullWidth ? s.fullIdentity : s.identity;
  const identity = fullWidth ? (
    <PlaybackIdentity
      title={title}
      subtitle={subtitle}
      compact={compactIdentity}
    />
  ) : (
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
          className={
            fullWidth
              ? "overflow-hidden"
              : "bg-surface-card shadow-xl overflow-hidden"
          }
          style={[
            fullWidth ? s.fullCover : [s.artworkFrame, STYLE_BORDER_DEFAULT],
            artworkOnly && { marginBottom: 0 },
            compactIdentity && { marginBottom: 10 },
            {
              height: artworkHeight,
              // In the bounded stage Yoga shrinks the cover and derives its
              // width in the same pass as the title, even midway through rotation.
              ...(fullWidth && artworkHeightBudget === undefined
                ? { flexShrink: 1 }
                : { width: artworkHeight * safeArtworkAspectRatio }),
              maxWidth: "100%",
              aspectRatio: safeArtworkAspectRatio,
            },
            artworkVisibilityStyle,
          ]}
        >
          <View
            ref={artworkRef}
            collapsable={false}
            testID="normal-player-artwork-face"
            style={[s.artworkFace, fullWidth && s.fullFace]}
          >
            {artwork}
          </View>
        </Animated.View>
      </PodcastCollapseSwipe>
      {artworkOnly ? null : onTitlePress ? (
        <TouchableOpacity
          style={identityStyle}
          onLayout={identityLayout}
          onPress={onTitlePress}
          accessibilityRole="button"
          accessibilityLabel={titleLabel}
        >
          {identity}
        </TouchableOpacity>
      ) : (
        <View
          style={[identityStyle, compactIdentity && { marginBottom: 0 }]}
          onLayout={identityLayout}
        >
          {identity}
        </View>
      )}
    </>
  );
}
export function PodcastActionButton({
  children,
  compact = false,
  label,
  iconSlotTestID,
  statusLabel,
  style,
  ...buttonProps
}: Pick<
  PressableProps,
  | "accessibilityLabel"
  | "accessibilityState"
  | "disabled"
  | "onPress"
  | "testID"
> & {
  children: ReactNode;
  label: string;
  compact?: boolean;
  iconSlotTestID?: string;
  statusLabel?: string | null;
  style?: ViewProps["style"];
}) {
  const s = useThemedStyles(styles);
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const unavailable = !buttonProps.onPress;
  return (
    <Pressable
      {...buttonProps}
      accessibilityRole="button"
      disabled={unavailable || buttonProps.disabled}
      style={[
        s.actionButton,
        compact && s.compactAction,
        unavailable && s.unavailableAction,
      ]}
    >
      {({ pressed }) => (
        <>
          <View
            pointerEvents="none"
            style={[
              PODCAST_ACTION_OUTLINE,
              STYLE_PLAYER_SPEED_OPTION,
              style,
              pressed && s.actionPressed,
            ]}
          />
          <View testID={iconSlotTestID} style={s.actionIconSlot}>
            {children}
          </View>
          <Text
            className="font-mono font-bold"
            style={s.actionText}
            maxFontSizeMultiplier={1.7}
            numberOfLines={1}
          >
            {label}
          </Text>
          {statusLabel ? (
            <Text
              className="font-mono font-bold uppercase text-text-muted"
              style={{ fontSize: 9 }}
              maxFontSizeMultiplier={1.7}
              numberOfLines={1}
            >
              {statusLabel}
            </Text>
          ) : null}
        </>
      )}
    </Pressable>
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
    <View style={fitWidth ? s.centerTransport : s.transport}>{children}</View>
  );
}

export function PlaybackTimeline({
  children,
  elapsed,
  end,
}: {
  children: ReactNode;
  elapsed: string;
  end: string;
}) {
  const { height } = useModalFrame();
  const compact = Platform.OS === "ios" && height < 500;
  const clock = { fontSize: 10.5, lineHeight: 14 };
  return (
    <View className="w-full" style={{ marginBottom: compact ? 10 : 28 }}>
      {children}
      <View className="flex-row justify-between" style={{ direction: "ltr" }}>
        <Text
          className="text-text-muted font-mono"
          style={clock}
          maxFontSizeMultiplier={1.8}
        >
          {elapsed}
        </Text>
        <Text
          className="text-text-muted font-mono"
          style={clock}
          maxFontSizeMultiplier={1.8}
        >
          {end}
        </Text>
      </View>
    </View>
  );
}

type PodcastPlaybackContent = {
  sideBySide?: boolean;
  roomy?: boolean;
  widePane?: boolean;
  captionPane?: boolean;
  playbackTitle?: ReactNode;
  actions: ReactNode;
  progress: ReactNode;
  transport: ReactNode;
  tools?: {
    adjustment: ReturnType<typeof usePodcastPlayerAdjustment>;
    rate: number;
    speedDisabled?: boolean;
    onRateChange: (rate: number) => void;
  };
};

export function PodcastPlaybackControls({
  actions,
  progress,
  transport,
  tools,
  pinPlayback = false,
  intensive = false,
  sideBySide = false,
  roomy = false,
  widePane = roomy,
  captionPane = false,
  playbackTitle,
}: PodcastPlaybackContent & {
  pinPlayback?: boolean;
  intensive?: boolean;
}) {
  const s = useThemedStyles(styles);
  const { formatter } = useI18n();
  const player = intensive ? "intensive" : "normal";
  const fullWidth = intensive || Boolean(tools);
  const speedExpanded = tools?.adjustment.activeAdjustment === "speed";
  const { current, slower, faster } = getPodcastSpeedSteps(tools?.rate ?? 1);
  const rateLabel = tools
    ? `${formatter.formatNumber(current, { maximumFractionDigits: 2 })}×`
    : "";
  const changeRate = (rate: number) => {
    tools?.adjustment.resetAdjustmentAutoFold();
    tools?.onRateChange(rate);
  };
  const railSpeed = tools ? (
    <PodcastPlaybackSpeedControl
      expanded={speedExpanded}
      inActionRail
      rateOnly
      disabled={tools.speedDisabled}
      rate={current}
      rateLabel={rateLabel}
      canDecrease={!tools.speedDisabled && slower < current}
      canIncrease={!tools.speedDisabled && faster > current}
      onExpand={() => tools.adjustment.expandAdjustmentControl("speed")}
      onCollapse={tools.adjustment.collapseAdjustmentControl}
      onDecrease={() => changeRate(slower)}
      onIncrease={() => changeRate(faster)}
    />
  ) : null;
  // Only the trailing Intensive control needs pinning to expand into view.
  const pinSpeed = intensive && speedExpanded && Boolean(actions);
  const scrollHint =
    (sideBySide || roomy) && pinPlayback && Boolean(tools) && !intensive;
  const controls = (
    <>
      {playbackTitle ? <View style={s.paneTitle}>{playbackTitle}</View> : null}
      {actions || railSpeed ? (
        <View
          className={fullWidth ? "w-full" : "w-full mb-6"}
          style={s.actionStrip}
        >
          <ActionRail
            testID={`${player}-player-action-rail`}
            contentContainerStyle={[
              s.actionRow,
              fullWidth && !pinSpeed && s.insetActions,
              pinSpeed && s.beforeStepper,
            ]}
            style={roomy ? s.fittedScroller : s.actionScroller}
          >
            {!intensive && railSpeed}
            {actions}
            {intensive && !pinSpeed && railSpeed}
          </ActionRail>
          {scrollHint && <View pointerEvents="none" style={s.railFade} />}
          {pinSpeed && <View style={s.trailingStepper}>{railSpeed}</View>}
        </View>
      ) : null}
      {fullWidth ? <View style={s.insetProgress}>{progress}</View> : progress}
      {transport ? (
        <PodcastPlaybackTransport fitWidth={pinPlayback || intensive}>
          {transport}
        </PodcastPlaybackTransport>
      ) : null}
    </>
  );
  return pinPlayback ? (
    <View
      testID={`${player}-player-footer`}
      style={[
        s.playbackFooter,
        fullWidth && s.fullWidthFooter,
        tools && !intensive && s.centerColumn,
        sideBySide && s.playbackPane,
        sideBySide && widePane && { minWidth: WIDE_PLAYBACK_WIDTH },
        captionPane && { minWidth: 292 },
      ]}
    >
      {controls}
    </View>
  ) : (
    controls
  );
}

export function PodcastListenBody({
  stage,
  actions,
  progress,
  transport,
  tools,
  liveCaptionsVisible = false,
  fitWidth,
  pinPlayback = false,
  sideBySide = false,
  roomy = false,
  playbackTitle,
}: PodcastPlaybackContent & {
  stage:
    | ReactNode
    | ((artworkHeightBudget: number, viewport?: StageViewport) => ReactNode);
  liveCaptionsVisible?: boolean;
  /** Available width for a bounded cover that flexes rather than scrolling. */
  fitWidth?: number;
  /** Full-screen callers provide the safe-area frame; only the stage scrolls. */
  pinPlayback?: boolean;
}) {
  const s = useThemedStyles(styles);
  const [viewport, setViewport] = useState<StageViewport>();
  const onStageLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const { width, height } = nativeEvent.layout;
    setViewport((previous) =>
      previous && previous.height === height && previous.width === width
        ? previous
        : { width, height },
    );
  }, []);
  const stagePadding = tools ? 0 : spacingTokens.md;
  const stageHeight = Math.max(
    0,
    (viewport?.height ?? Infinity) - stagePadding,
  );
  const bodyWidth = Math.min(fitWidth ?? 0, 2 * PLAYER_COLUMN);
  const widePane = roomy || (sideBySide && !playbackTitle && bodyWidth >= 658);
  const paneWidth = sideBySide
    ? Math.max(
        bodyWidth / 2,
        widePane ? WIDE_PLAYBACK_WIDTH : MIN_PLAYBACK_WIDTH,
      )
    : 0;
  const stageViewport = fitWidth
    ? { width: bodyWidth - paneWidth, height: Infinity }
    : viewport;
  const stageContent =
    typeof stage === "function"
      ? stage(stageHeight, tools ? stageViewport : undefined)
      : stage;
  // Stage measurements during a resize shouldn't rebuild the action rail.
  const playbackControls = useMemo(
    () => (
      <PodcastPlaybackControls
        actions={actions}
        progress={progress}
        transport={transport}
        tools={tools}
        pinPlayback={pinPlayback}
        sideBySide={sideBySide}
        roomy={roomy}
        widePane={widePane}
        captionPane={sideBySide && liveCaptionsVisible && !widePane}
        playbackTitle={playbackTitle}
      />
    ),
    [
      actions,
      progress,
      transport,
      tools,
      pinPlayback,
      sideBySide,
      roomy,
      widePane,
      playbackTitle,
      liveCaptionsVisible,
    ],
  );
  if (pinPlayback) {
    return (
      <View
        testID="normal-player-body"
        style={[
          s.stageViewport,
          tools && s.playerBody,
          sideBySide && s.splitBody,
        ]}
      >
        {liveCaptionsVisible ? (
          <View
            style={[
              s.stageViewport,
              sideBySide ? s.splitCaptions : s.liveStage,
            ]}
          >
            {stageContent}
          </View>
        ) : fitWidth ? (
          <View style={[s.stageViewport, s.scrollStage, s.fullStage]}>
            {stageContent}
          </View>
        ) : (
          <ScrollView
            testID="normal-player-stage-scroll"
            style={s.stageViewport}
            contentContainerStyle={[s.scrollStage, tools && s.fullStage]}
            contentInsetAdjustmentBehavior="never"
            showsVerticalScrollIndicator={false}
            onLayout={onStageLayout}
          >
            {stageContent}
            {!tools && <View style={s.stageSpacing} />}
          </ScrollView>
        )}
        {playbackControls}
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
const styles = createThemedStyles(({ colors }) => ({
  artworkFrame: {
    borderRadius: PODCAST_PLAYER_ARTWORK_FRAME_RADIUS,
    borderWidth: PODCAST_PLAYER_ARTWORK_BORDER_WIDTH,
    marginBottom: STAGE_GAP,
  },
  identity: { width: "100%", marginBottom: STAGE_GAP },
  fullCover: {
    borderRadius: PODCAST_FULL_COVER_RADIUS,
    backgroundColor: colors.surface.card,
    marginBottom: COVER_TITLE_GAP,
  },
  fullFace: { borderRadius: PODCAST_FULL_COVER_RADIUS },
  fullIdentity: {
    width: "100%",
    maxWidth: PODCAST_FULL_COVER_MAX_SIZE,
    marginBottom: TITLE_ACTION_GAP,
  },
  playbackIdentity: { gap: 5 },
  paneTitle: {
    width: "100%",
    paddingHorizontal: PODCAST_PLAYER_INSET,
    marginBottom: 16,
  },
  fullTitle: {
    color: colors.text.primary,
    fontSize: 22.5,
    lineHeight: 28,
    fontWeight: "700",
    letterSpacing: -0.45,
    writingDirection: "auto",
  },
  fullSubtitle: {
    color: colors.text.secondary,
    fontSize: 16,
    lineHeight: 21,
    writingDirection: "auto",
  },
  artworkFace: {
    flex: 1,
    borderRadius: PODCAST_PLAYER_ARTWORK_FACE_RADIUS,
    overflow: "hidden",
  },
  stageViewport: { flex: 1, minHeight: 0 },
  playerBody: {
    width: "100%",
    maxWidth: 2 * PLAYER_COLUMN,
    alignSelf: "center",
  },
  splitBody: { flexDirection: "row" },
  centerColumn: { width: "100%", maxWidth: PLAYER_COLUMN, alignSelf: "center" },
  playbackPane: {
    width: "50%",
    minWidth: MIN_PLAYBACK_WIDTH,
    justifyContent: "center",
  },
  scrollStage: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: STAGE_SIDE_PADDING,
    paddingTop: spacingTokens.md,
  },
  fullStage: {
    justifyContent: "center",
    paddingTop: 0,
    paddingHorizontal: PODCAST_PLAYER_INSET,
  },
  liveStage: { paddingHorizontal: STAGE_SIDE_PADDING },
  splitCaptions: { paddingStart: PODCAST_PLAYER_INSET },
  playbackFooter: {
    flexShrink: 0,
    alignItems: "center",
    paddingHorizontal: STAGE_SIDE_PADDING,
    paddingBottom: spacingTokens.md,
  },
  // Use only free space so the lift cannot add scrolling on a short screen.
  stageSpacing: { flexBasis: 0, flexGrow: 1, maxHeight: spacingTokens.xxl },
  fullWidthFooter: { paddingHorizontal: 0 },
  insetProgress: { width: "100%", paddingHorizontal: PODCAST_PLAYER_INSET },
  actionStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  trailingStepper: { marginStart: 6, marginEnd: PODCAST_PLAYER_INSET },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: PODCAST_ACTION_TARGET,
    gap: 6,
    paddingHorizontal: 1,
  },
  insetActions: { paddingHorizontal: PODCAST_PLAYER_INSET },
  railFade: {
    position: "absolute",
    top: 0,
    bottom: 0,
    end: 0,
    // The final action must be fully opaque at the end of the rail.
    width: PODCAST_PLAYER_INSET,
    experimental_backgroundImage: `linear-gradient(to ${I18nManager.isRTL ? "left" : "right"}, ${rgbaToken(colors.surface.canvasRgb, 0)}, ${colors.surface.canvas})`,
  },
  beforeStepper: {
    flexGrow: 1,
    justifyContent: "center",
    paddingStart: PODCAST_PLAYER_INSET,
    paddingEnd: 0,
  },
  // Center the viewport, not its contents: overflow must start at the first action.
  fittedScroller: { flexGrow: 0, flexShrink: 1, overflow: "hidden" },
  actionScroller: { flex: 1, overflow: "hidden" },
  actionButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    minWidth: PODCAST_ACTION_MIN_WIDTH,
    height: PODCAST_ACTION_TARGET,
    paddingHorizontal: 9,
    gap: 4,
  },
  compactAction: {
    flexGrow: 1,
    minWidth: PODCAST_ACTION_TARGET,
    paddingHorizontal: 6,
  },
  actionIconSlot: {
    alignItems: "center",
    height: 18,
    justifyContent: "center",
    width: 18,
  },
  unavailableAction: { opacity: 0.48 },
  actionText: { color: colors.text.primary, fontSize: 11 },
  actionPressed: { backgroundColor: colors.surface.raised },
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
  // Preserve the original 108pt skip-to-play centers, yielding only on narrow screens.
  centerTransport: {
    direction: "ltr",
    width: "100%",
    maxWidth: 272,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
}));
