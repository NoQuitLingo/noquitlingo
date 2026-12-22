import { useContext, useLayoutEffect } from "react";
import { ReportUploadHeight } from "../../lib/mobileWindowInsets";
import {
  ActivityIndicator,
  I18nManager,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import Animated, {
  FadeOut,
  ReduceMotion,
  useAnimatedProps,
} from "react-native-reanimated";
import { ChromeText as Text } from "../../components/ui/ChromeText";
import { StateTransition } from "../../components/ui/StateTransition";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useSmoothedProgress } from "../../components/ui/useSmoothedProgress";
import Svg, { Circle } from "react-native-svg";
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  Pause,
  Play,
  X,
} from "lucide-react-native";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  getActionFailureFeedback,
  type ContentUploadQueueItem,
  type ContentUploadQueueSnapshot,
} from "@noquitlingo/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import {
  useMobileContentUploadActions,
  useMobileContentUploadSnapshot,
} from "./MobileContentUploadProvider";
import {
  getUploadErrorCode,
  isUnsupportedUploadFormat,
} from "./mobileContentUploadErrors";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const UPLOAD_RING_SIZE = 44;
const UPLOAD_RING_RADIUS = 18;
const UPLOAD_RING_CIRCUMFERENCE = 2 * Math.PI * UPLOAD_RING_RADIUS;
const uploadFeedbackExit = FadeOut.duration(160).reduceMotion(
  ReduceMotion.System,
);

function isSettledUploadPhase(phase: ContentUploadQueueItem["phase"]): boolean {
  return ["ready", "failed", "removed", "canceled", "expired"].includes(phase);
}

function getUploadErrorDescriptor(
  item: ContentUploadQueueItem,
): MessageDescriptor {
  const code = getUploadErrorCode(item);
  if (code === "content_upload.session_expired") {
    return describeMessage("sources:uploads.errors.expired");
  }
  if (
    code === "content_upload.insufficient_storage" ||
    code === "content_upload.storage_failed"
  ) {
    return describeMessage("sources:uploads.destination.storage");
  }
  if (code === "content_upload.protected_file") {
    return describeMessage("sources:uploads.errors.protectedFile");
  }
  if (isUnsupportedUploadFormat(code)) {
    return describeMessage("sources:uploads.errors.unsupportedFormat");
  }
  if (
    code === "content_upload.unsafe_archive" ||
    code === "content_upload.empty" ||
    code.startsWith("content_upload.invalid_")
  ) {
    return describeMessage(
      item.contentKind === "audiobook"
        ? "sources:uploads.errors.invalidAudiobook"
        : "sources:uploads.errors.invalidFile",
    );
  }
  if (
    code === "content_upload.disabled" ||
    code === "content_upload.converter_unavailable"
  ) {
    return describeMessage("sources:uploads.errors.unavailable");
  }
  if (code === "content_upload.removed_by_admin") {
    return describeMessage("sources:uploads.errors.removed");
  }
  const fallback = describeMessage("sources:uploads.errors.title");
  if (!item.failure) return fallback;
  const feedback = getActionFailureFeedback(item.failure, {
    titleDescriptor: fallback,
    messageDescriptor: fallback,
  });
  return feedback.category === "service" || feedback.category === "connection"
    ? feedback.titleDescriptor
    : feedback.messageDescriptor;
}

function phaseLabel(
  phase: ContentUploadQueueItem["phase"],
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (phase) {
    case "waiting":
      return t("sources:uploads.status.waiting");
    case "uploading":
      return t("sources:uploads.status.uploading");
    case "paused":
      return t("sources:uploads.status.paused");
    case "checking":
      return t("sources:uploads.status.validating");
    case "reselect":
      return t("sources:uploads.status.reselect");
    case "queued":
      return t("sources:uploads.status.queued");
    case "validating":
      return t("sources:uploads.status.validating");
    case "indexing":
      return t("sources:uploads.status.indexing");
    case "ready":
      return t("sources:uploads.status.ready");
    case "failed":
      return t("sources:uploads.status.failed");
    case "removed":
      return t("sources:uploads.status.removed");
    case "canceled":
      return t("sources:uploads.status.canceled");
    case "expired":
      return t("sources:uploads.status.expired");
  }
}

function MobileUploadQueueRing({
  failed,
  phase,
  position,
  ready,
  transferProgress,
}: {
  failed: boolean;
  phase: ContentUploadQueueItem["phase"];
  position: string;
  ready: boolean;
  transferProgress: number | null;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();

  if (failed) {
    return (
      <View style={themedStyles.terminalIconShell}>
        <AlertTriangle
          color={colors.text.primary}
          size={18}
          testID="mobile-content-upload-failed-icon"
        />
      </View>
    );
  }
  if (phase === "canceled") {
    return (
      <View style={themedStyles.terminalIconShell}>
        <X
          color={colors.text.muted}
          size={18}
          testID="mobile-content-upload-canceled-icon"
        />
      </View>
    );
  }
  if (ready) {
    return (
      <View style={themedStyles.terminalIconShell}>
        <CheckCircle2
          color={colors.text.primary}
          size={18}
          testID="mobile-content-upload-complete-icon"
        />
      </View>
    );
  }

  // A revoked picker grant needs an action, not a progress animation.
  if (phase === "reselect") return null;

  if (transferProgress === null) {
    return (
      <View style={themedStyles.queueRingShell}>
        <ActivityIndicator
          size="small"
          color={colors.action.primaryBg}
          testID="mobile-content-upload-indeterminate"
        />
      </View>
    );
  }
  return <UploadTransferRing progress={transferProgress} position={position} />;
}

function UploadTransferRing({
  progress,
  position,
}: {
  progress: number;
  position: string;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const displayed = useSmoothedProgress(progress);
  const animatedProps = useAnimatedProps(() => ({
    strokeDashoffset: UPLOAD_RING_CIRCUMFERENCE * (1 - displayed.value),
  }));

  return (
    <View style={themedStyles.queueRingShell}>
      <Svg
        height={UPLOAD_RING_SIZE}
        pointerEvents="none"
        viewBox={`0 0 ${UPLOAD_RING_SIZE} ${UPLOAD_RING_SIZE}`}
        width={UPLOAD_RING_SIZE}
      >
        <Circle
          cx={UPLOAD_RING_SIZE / 2}
          cy={UPLOAD_RING_SIZE / 2}
          fill="none"
          r={UPLOAD_RING_RADIUS}
          stroke={colors.surface.raised}
          strokeWidth={3}
        />
        <AnimatedCircle
          cx={UPLOAD_RING_SIZE / 2}
          cy={UPLOAD_RING_SIZE / 2}
          fill="none"
          r={UPLOAD_RING_RADIUS}
          stroke={colors.action.primaryBg}
          strokeDasharray={UPLOAD_RING_CIRCUMFERENCE}
          animatedProps={animatedProps}
          strokeLinecap="round"
          strokeWidth={3}
          testID="mobile-content-upload-progress-ring"
          transform={`rotate(-90 ${UPLOAD_RING_SIZE / 2} ${UPLOAD_RING_SIZE / 2})`}
        />
      </Svg>
      <Text maxFontSizeMultiplier={1.4} style={themedStyles.queueRingCount}>
        {position}
      </Text>
    </View>
  );
}

export function MobileContentUploadProgressCard({
  inline = false,
  onCancel,
  onCancelReadingBatch,
  onChooseFiles,
  onDismiss,
  onPause,
  onReselect,
  onResume,
  onRetry,
  snapshot,
}: {
  inline?: boolean;
  onCancel?: (id: string) => void;
  onCancelReadingBatch?: (id: string) => void;
  onChooseFiles: () => void;
  onDismiss: () => void;
  onPause?: (id: string) => void;
  onReselect?: (id: string) => void;
  onResume?: (id: string) => void;
  onRetry: (id: string) => void;
  snapshot: ContentUploadQueueSnapshot;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { formatMessage, formatter, t } = useI18n();
  if (snapshot.totalCount === 0) return null;

  const activeItem =
    snapshot.items.find(
      (item) => !isSettledUploadPhase(item.phase) && item.phase !== "waiting",
    ) ?? snapshot.items.find((item) => !isSettledUploadPhase(item.phase));
  const failedItem = snapshot.items.find((item) =>
    ["failed", "removed", "expired"].includes(item.phase),
  );
  const displayItem =
    activeItem ??
    failedItem ??
    snapshot.items.find((item) => item.phase === "canceled") ??
    snapshot.items[snapshot.items.length - 1];
  if (!displayItem) return null;

  const isReading = displayItem.contentKind === "reading";
  const cancelTransfer = isReading ? onCancelReadingBatch : onCancel;
  const canCancel =
    displayItem.phase === "uploading" ||
    (!isReading && ["paused", "reselect"].includes(displayItem.phase));
  const itemIndex = snapshot.items.findIndex(
    (item) => item.id === displayItem.id,
  );
  const current = Math.max(1, itemIndex + 1);
  const failed = ["failed", "removed", "expired"].includes(displayItem.phase);
  const complete =
    !snapshot.isActive && snapshot.readyCount === snapshot.totalCount;
  const position = `${formatter.formatNumber(current)}/${formatter.formatNumber(
    snapshot.totalCount,
  )}`;
  const transferProgress =
    ["uploading", "paused"].includes(displayItem.phase) &&
    displayItem.totalSizeBytes > 0
      ? Math.min(
          1,
          Math.max(
            0,
            displayItem.committedSizeBytes / displayItem.totalSizeBytes,
          ),
        )
      : null;
  const status = failed
    ? formatMessage(getUploadErrorDescriptor(displayItem))
    : complete
      ? t("sources:uploads.progress.completeTitle")
      : transferProgress !== null
        ? `${phaseLabel(displayItem.phase, t)} · ${formatter.formatNumber(transferProgress, { style: "percent", maximumFractionDigits: 0 })}`
        : phaseLabel(displayItem.phase, t);
  const statusWithPosition =
    !failed && snapshot.totalCount > 1 ? `${status} · ${position}` : status;

  return (
    <View
      accessibilityLiveRegion="polite"
      style={[themedStyles.card, inline && themedStyles.inlineCard]}
      testID="mobile-content-upload-progress"
    >
      <View style={themedStyles.taskRow}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <StateTransition
            stateKey={`${displayItem.id}:${complete}`}
            animate={complete && !inline}
          >
            <MobileUploadQueueRing
              key={`${displayItem.id}:${displayItem.attempt}`}
              failed={failed}
              phase={displayItem.phase}
              position={position}
              ready={complete}
              transferProgress={transferProgress}
            />
          </StateTransition>
        </View>
        <View
          accessible
          accessibilityLabel={displayItem.name}
          accessibilityValue={{ text: statusWithPosition }}
          style={themedStyles.copy}
        >
          <Text
            maxFontSizeMultiplier={1.7}
            numberOfLines={failed ? 2 : 1}
            style={themedStyles.filename}
          >
            {displayItem.name}
          </Text>
          {inline || transferProgress === null ? (
            <StateTransition
              stateKey={`${displayItem.id}:${displayItem.phase}`}
              animate={!inline || !complete}
            >
              <Text
                maxFontSizeMultiplier={1.7}
                numberOfLines={failed ? undefined : 2}
                style={[
                  themedStyles.status,
                  failed && themedStyles.failureReason,
                ]}
              >
                {transferProgress === null ? statusWithPosition : status}
              </Text>
            </StateTransition>
          ) : null}
        </View>
        {displayItem.phase === "reselect" && onReselect ? (
          <Pressable
            accessibilityLabel={t("sources:uploads.actions.reselect")}
            accessibilityRole="button"
            hitSlop={4}
            onPress={() => onReselect(displayItem.id)}
            style={themedStyles.iconAction}
          >
            <FileUp color={colors.text.primary} size={18} />
          </Pressable>
        ) : null}
        {!isReading && displayItem.phase === "uploading" && onPause ? (
          <Pressable
            accessibilityLabel={t("sources:uploads.actions.pause")}
            accessibilityRole="button"
            hitSlop={6}
            onPress={() => onPause(displayItem.id)}
            style={themedStyles.control}
          >
            <Pause color={colors.text.muted} size={16} />
          </Pressable>
        ) : null}
        {!isReading && displayItem.phase === "paused" && onResume ? (
          <Pressable
            accessibilityLabel={t("sources:uploads.actions.resume")}
            accessibilityRole="button"
            hitSlop={6}
            onPress={() => onResume(displayItem.id)}
            style={themedStyles.control}
          >
            <Play color={colors.text.muted} size={16} />
          </Pressable>
        ) : null}
        {canCancel && cancelTransfer ? (
          <Pressable
            accessibilityLabel={t("common:actions.cancel")}
            accessibilityRole="button"
            hitSlop={6}
            onPress={() => cancelTransfer(displayItem.id)}
            style={isReading ? themedStyles.dismiss : themedStyles.control}
          >
            <X color={colors.text.muted} size={16} />
          </Pressable>
        ) : null}
        {failed && displayItem.retryable ? (
          <RetryIconButton
            accessibilityLabel={t("sources:uploads.mobile.retryFile", {
              name: displayItem.name,
            })}
            onPress={() => onRetry(displayItem.id)}
          />
        ) : null}
        {!snapshot.isActive && (!inline || !complete) ? (
          <Pressable
            accessibilityLabel={t("sources:uploads.actions.dismiss")}
            accessibilityRole="button"
            onPress={onDismiss}
            style={themedStyles.dismiss}
          >
            <X color={colors.text.muted} size={16} />
          </Pressable>
        ) : null}
      </View>
      {failed && !displayItem.retryable ? (
        <Pressable
          accessibilityRole="button"
          onPress={onChooseFiles}
          style={[themedStyles.action, themedStyles.replacementAction]}
        >
          <FileUp color={colors.text.primary} size={14} />
          <Text style={themedStyles.actionText}>
            {t("sources:uploads.actions.chooseAnother")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function MobileContentUploadProgressBubbleView({
  bottomOffset = 16,
  onCancel,
  onChooseFiles,
  onDismiss,
  onPause,
  onReselect,
  onResume,
  onRetry,
  safeAreaBottom = 0,
  snapshot,
}: {
  bottomOffset?: number;
  onCancel?: (id: string) => void;
  onChooseFiles: () => void;
  onDismiss: () => void;
  onPause?: (id: string) => void;
  onReselect?: (id: string) => void;
  onResume?: (id: string) => void;
  onRetry: (id: string) => void;
  safeAreaBottom?: number;
  snapshot: ContentUploadQueueSnapshot;
}) {
  const themedStyles = useThemedStyles(styles);
  const { left, right } = useSafeAreaInsets();
  const reportHeight = useContext(ReportUploadHeight);
  const visible = snapshot.totalCount > 0;
  useLayoutEffect(() => {
    if (visible) return () => reportHeight?.(0);
  }, [reportHeight, visible]);
  if (!visible) return null;

  return (
    <Animated.View
      // The iOS transport takes back this space in the same layout pass.
      // Don't leave an exiting copy over its newly accessible controls.
      exiting={
        Platform.OS === "ios" && reportHeight ? undefined : uploadFeedbackExit
      }
      onLayout={(event) => reportHeight?.(event.nativeEvent.layout.height)}
      pointerEvents="box-none"
      style={[
        themedStyles.root,
        {
          bottom: Math.max(safeAreaBottom + 12, bottomOffset),
          start: 12 + (I18nManager.isRTL ? right : left),
          end: 12 + (I18nManager.isRTL ? left : right),
        },
      ]}
      testID="mobile-content-upload-progress-root"
    >
      <MobileContentUploadProgressCard
        onCancel={onCancel}
        onChooseFiles={onChooseFiles}
        onDismiss={onDismiss}
        onPause={onPause}
        onReselect={onReselect}
        onResume={onResume}
        onRetry={onRetry}
        snapshot={snapshot}
      />
    </Animated.View>
  );
}

export function MobileContentUploadProgressBubble({
  bottomOffset = 16,
}: {
  bottomOffset?: number;
}) {
  const insets = useSafeAreaInsets();
  const snapshot = useMobileContentUploadSnapshot();
  const { cancel, chooseFiles, clearSettled, pause, reselect, resume, retry } =
    useMobileContentUploadActions();

  return (
    <MobileContentUploadProgressBubbleView
      bottomOffset={bottomOffset}
      onCancel={(id) => void cancel(id)}
      onChooseFiles={() => void chooseFiles()}
      onDismiss={clearSettled}
      onPause={(id) => pause(id)}
      onReselect={reselect}
      onResume={(id) => resume(id)}
      onRetry={(id) => {
        retry(id);
      }}
      safeAreaBottom={insets.bottom}
      snapshot={snapshot}
    />
  );
}

const styles = createThemedStyles(
  ({ colors, floatingGlassSurface, shadows }) => ({
    root: {
      alignItems: "flex-end",
      position: "absolute",
      zIndex: 900,
    },
    card: {
      ...floatingGlassSurface,
      borderCurve: "continuous",
      borderRadius: 20,
      borderWidth: StyleSheet.hairlineWidth,
      gap: 8,
      maxWidth: 360,
      minHeight: 62,
      paddingHorizontal: 10,
      paddingVertical: 9,
      width: "100%",
      ...shadows.soft,
    },
    taskRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
    },
    inlineCard: {
      backgroundColor: colors.surface.raised,
      borderColor: colors.border.subtle,
      maxWidth: "100%",
      elevation: 0,
      shadowOpacity: 0,
    },
    terminalIconShell: {
      alignItems: "center",
      backgroundColor: colors.surface.raised,
      borderRadius: 999,
      height: UPLOAD_RING_SIZE,
      justifyContent: "center",
      width: UPLOAD_RING_SIZE,
    },
    queueRingShell: {
      alignItems: "center",
      height: UPLOAD_RING_SIZE,
      justifyContent: "center",
      position: "relative",
      width: UPLOAD_RING_SIZE,
    },
    queueRingCount: {
      color: colors.text.primary,
      fontSize: 8,
      fontVariant: ["tabular-nums"],
      fontWeight: "800",
      position: "absolute",
    },
    copy: {
      flex: 1,
      minWidth: 0,
    },
    filename: {
      color: colors.text.primary,
      fontSize: 13,
      fontWeight: "700",
      writingDirection: "auto",
    },
    status: {
      color: colors.text.muted,
      fontSize: 11,
      lineHeight: 15,
      marginTop: 2,
    },
    failureReason: {
      fontSize: 12,
      lineHeight: 17,
    },
    action: {
      alignItems: "center",
      backgroundColor: colors.surface.card,
      borderColor: colors.border.default,
      borderRadius: 999,
      borderWidth: 1,
      flexDirection: "row",
      gap: 5,
      justifyContent: "center",
      minHeight: 40,
      paddingHorizontal: 11,
    },
    iconAction: {
      alignItems: "center",
      backgroundColor: colors.surface.card,
      borderColor: colors.border.default,
      borderRadius: 999,
      borderWidth: 1,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    replacementAction: {
      alignSelf: "flex-end",
      minHeight: 44,
    },
    actionText: {
      color: colors.text.primary,
      fontSize: 11,
      fontWeight: "700",
    },
    control: {
      alignItems: "center",
      borderRadius: 999,
      height: 40,
      justifyContent: "center",
      width: 36,
    },
    dismiss: {
      alignItems: "center",
      borderRadius: 999,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
  }),
);
