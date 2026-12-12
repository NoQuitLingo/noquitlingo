import {
  useCallback,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  Pressable,
  Text,
  TouchableOpacity,
  ScrollView,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type PressableProps,
  type ViewProps,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { type AnimatedProps } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  ChevronDown,
  ListMusic,
  SkipBack,
  SkipForward,
} from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { ActionRail } from "../../components/ui/ActionRail";
import { spacingTokens } from "../../styles/tokens";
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
export function PodcastArtworkTitleStage({
  artwork,
  artworkRef,
  onArtworkLayout,
  artworkVisibilityStyle,
  artworkAspectRatio = 1,
  fullWidth = false,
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
            artworkHeightBudget - identityHeight - stageGaps,
          ),
        );
  const identityLayout =
    artworkHeightBudget === undefined ? undefined : onIdentityLayout;
  const identityStyle = fullWidth ? s.fullIdentity : s.identity;
  const identity = (
    <>
      <Text
        className={
          fullWidth
            ? undefined
            : "text-text-primary text-2xl font-bold font-serif text-center"
        }
        style={fullWidth ? s.fullTitle : undefined}
        numberOfLines={3}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text
          className={
            fullWidth
              ? undefined
              : "text-text-secondary text-sm text-center mt-2"
          }
          style={fullWidth ? s.fullSubtitle : undefined}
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
            style={[s.artworkFace, fullWidth && s.fullFace]}
          >
            {artwork}
          </View>
        </Animated.View>
      </PodcastCollapseSwipe>
      {onTitlePress ? (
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
        <View style={identityStyle} onLayout={identityLayout}>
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
  return (
    <Pressable
      {...buttonProps}
      accessibilityRole="button"
      style={[s.actionButton, compact && s.compactAction]}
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
            className="font-mono text-[11px] font-bold"
            style={s.actionText}
            numberOfLines={1}
          >
            {label}
          </Text>
          {statusLabel ? (
            <Text className="font-mono text-[9px] font-bold uppercase text-text-muted">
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
  leading,
  trailing,
}: {
  children: ReactNode;
  fitWidth?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
}) {
  const s = useThemedStyles(styles);
  if (fitWidth || (leading && trailing)) {
    return (
      <View style={s.transportRow}>
        {leading}
        <View style={s.centerTransport}>{children}</View>
        {trailing}
      </View>
    );
  }
  return <View style={s.transport}>{children}</View>;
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
  return (
    <View className="w-full mb-8">
      {children}
      <View className="flex-row justify-between">
        <Text className="text-text-muted text-xs font-mono">{elapsed}</Text>
        <Text className="text-text-muted text-xs font-mono">{end}</Text>
      </View>
    </View>
  );
}

type PodcastPlaybackContent = {
  actions: ReactNode;
  progress: ReactNode;
  transport: ReactNode;
  tools?: {
    adjustment: ReturnType<typeof usePodcastPlayerAdjustment>;
    rate: number;
    speedDisabled?: boolean;
    onRateChange: (rate: number) => void;
    list?: PlaybackAction;
  };
};

export function PodcastPlaybackControls({
  actions,
  progress,
  transport,
  tools,
  pinPlayback = false,
  intensive = false,
}: PodcastPlaybackContent & {
  pinPlayback?: boolean;
  intensive?: boolean;
}) {
  const s = useThemedStyles(styles);
  const { t, formatter } = useI18n();
  const player = intensive ? "intensive" : "normal";
  const list = tools?.list;
  const fullWidth = intensive || Boolean(tools);
  const { colors } = useMobileTheme();
  const speedExpanded = tools?.adjustment.activeAdjustment === "speed";
  const { current, slower, faster } = getPodcastSpeedSteps(tools?.rate ?? 1);
  const rateLabel = tools
    ? `${formatter.formatNumber(current, { maximumFractionDigits: 2 })}×`
    : "";
  const changeRate = (rate: number) => {
    tools?.adjustment.resetAdjustmentAutoFold();
    tools?.onRateChange(rate);
  };
  const railSpeed =
    tools && (intensive || speedExpanded) ? (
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
  // Keep both step buttons visible even when the other actions need to scroll.
  const stepper =
    speedExpanded && actions ? (
      <View style={intensive ? s.trailingStepper : s.speedStepper}>
        {railSpeed}
      </View>
    ) : null;
  const controls = (
    <>
      {actions || railSpeed ? (
        <View
          className={fullWidth ? "w-full" : "w-full mb-6"}
          style={s.actionStrip}
        >
          {!intensive && stepper}
          <ActionRail
            testID={`${player}-player-action-rail`}
            contentContainerStyle={[
              s.actionRow,
              fullWidth && !stepper && s.insetActions,
              intensive && stepper && s.beforeStepper,
            ]}
            style={s.actionScroller}
          >
            {actions}
            {!stepper && railSpeed}
          </ActionRail>
          {intensive && stepper}
        </View>
      ) : null}
      {fullWidth ? <View style={s.insetProgress}>{progress}</View> : progress}
      {transport ? (
        <PodcastPlaybackTransport
          fitWidth={pinPlayback || intensive}
          leading={
            tools &&
            list && (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t("podcast:player.playbackSpeed", {
                  rate: rateLabel,
                })}
                accessibilityState={{
                  expanded: speedExpanded,
                  disabled: tools.speedDisabled,
                }}
                disabled={tools.speedDisabled}
                onPress={() =>
                  speedExpanded
                    ? tools.adjustment.collapseAdjustmentControl()
                    : tools.adjustment.expandAdjustmentControl("speed")
                }
                style={s.sideButton}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={[s.rate, tools.speedDisabled && s.disabledRate]}
                >
                  {rateLabel}
                </Text>
              </TouchableOpacity>
            )
          }
          trailing={
            tools &&
            list && (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={list.label}
                onPress={() => {
                  tools.adjustment.collapseAdjustmentControl();
                  list.onPress();
                }}
                style={s.sideButton}
              >
                <ListMusic size={24} color={colors.text.primary} />
              </TouchableOpacity>
            )
          }
        >
          {transport}
        </PodcastPlaybackTransport>
      ) : null}
    </>
  );
  return pinPlayback ? (
    <View
      testID={`${player}-player-footer`}
      style={[s.playbackFooter, fullWidth && s.fullWidthFooter]}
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
  pinPlayback = false,
}: PodcastPlaybackContent & {
  stage: ReactNode | ((artworkHeightBudget: number) => ReactNode);
  liveCaptionsVisible?: boolean;
  /** Full-screen callers provide the safe-area frame; only the stage scrolls. */
  pinPlayback?: boolean;
}) {
  const s = useThemedStyles(styles);
  const [stageHeight, setStageHeight] = useState(Infinity);
  const stagePadding = tools ? 0 : spacingTokens.md;
  const onStageLayout = useCallback(
    ({ nativeEvent }: LayoutChangeEvent) => {
      setStageHeight(Math.max(0, nativeEvent.layout.height - stagePadding));
    },
    [stagePadding],
  );
  const stageContent = typeof stage === "function" ? stage(stageHeight) : stage;
  const playbackControls = (
    <PodcastPlaybackControls
      actions={actions}
      progress={progress}
      transport={transport}
      tools={tools}
      pinPlayback={pinPlayback}
    />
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
    gap: 5,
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
  actionStrip: { flexDirection: "row", alignItems: "center" },
  speedStepper: { marginStart: PODCAST_PLAYER_INSET, marginEnd: 6 },
  trailingStepper: { marginStart: 6, marginEnd: PODCAST_PLAYER_INSET },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: PODCAST_ACTION_TARGET,
    gap: 6,
    paddingHorizontal: 1,
  },
  insetActions: { paddingHorizontal: PODCAST_PLAYER_INSET },
  beforeStepper: {
    flexGrow: 1,
    justifyContent: "center",
    paddingStart: PODCAST_PLAYER_INSET,
    paddingEnd: 0,
  },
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
  actionText: { color: colors.text.primary },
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
  transportRow: {
    width: "100%",
    maxWidth: 420,
    alignSelf: "center",
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
  },
  // Preserve the original 108pt skip-to-play centers, yielding only on narrow screens.
  centerTransport: {
    width: 272,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sideButton: {
    flexBasis: 48,
    flexGrow: 1,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  rate: { fontWeight: "600", fontSize: 18, color: colors.text.primary },
  disabledRate: { color: colors.text.muted },
}));
