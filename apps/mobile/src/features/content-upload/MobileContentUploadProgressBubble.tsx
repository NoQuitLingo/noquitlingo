import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, { useAnimatedProps } from "react-native-reanimated";
import { StateTransition } from "../../components/ui/StateTransition";
import { useSmoothedProgress } from "../../components/ui/useSmoothedProgress";
import Svg, { Circle } from "react-native-svg";
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  Pause,
  Play,
  RotateCcw,
  X,
} from "lucide-react-native";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getActionFailureFeedback,
  type ContentUploadQueueItem,
  type ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";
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

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const UPLOAD_RING_SIZE = 44;
const UPLOAD_RING_RADIUS = 18;
const UPLOAD_RING_CIRCUMFERENCE = 2 * Math.PI * UPLOAD_RING_RADIUS;

function isSettledUploadPhase(phase: ContentUploadQueueItem["phase"]): boolean {
  return ["ready", "failed", "removed", "canceled", "expired"].includes(phase);
}

function getUploadErrorDescriptor(
  item: ContentUploadQueueItem,
): MessageDescriptor {
  const failureCode =
    item.failure && typeof item.failure === "object" && "code" in item.failure
      ? (item.failure as { code?: unknown }).code
      : undefined;
  const code =
    (typeof failureCode === "string" ? failureCode : undefined) ??
    item.upload?.error?.code ??
    "";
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
  if (
    code === "content_upload.unsupported_format" ||
    code === "content_upload.format_mismatch" ||
    code === "content_upload.unsafe_archive" ||
    code === "content_upload.unsupported_audio_format" ||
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
  if (item.failure) {
    return getActionFailureFeedback(item.failure, {
      titleDescriptor: describeMessage("sources:uploads.errors.title"),
      messageDescriptor: describeMessage(
        "sources:uploads.errors.defaultMessage",
      ),
    }).messageDescriptor;
  }
  return describeMessage("sources:uploads.errors.defaultMessage");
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
  committedSizeBytes,
  current,
  failed,
  phase,
  ready,
  total,
  totalSizeBytes,
}: {
  committedSizeBytes: number;
  current: number;
  failed: boolean;
  phase: ContentUploadQueueItem["phase"];
  ready: boolean;
  total: number;
  totalSizeBytes: number;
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

  if (!["uploading", "paused"].includes(phase) || totalSizeBytes <= 0) {
    return (
      <View style={themedStyles.queueRingShell}>
        <ActivityIndicator
          size={UPLOAD_RING_SIZE}
          color={colors.action.primaryBg}
          testID="mobile-content-upload-indeterminate"
        />
        <Text style={themedStyles.queueRingCount}>{`${current}/${total}`}</Text>
      </View>
    );
  }
  return (
    <UploadTransferRing
      progress={committedSizeBytes / totalSizeBytes}
      current={current}
      total={total}
    />
  );
}

function UploadTransferRing({
  progress,
  current,
  total,
}: {
  progress: number;
  current: number;
  total: number;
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
      <Text style={themedStyles.queueRingCount}>{`${current}/${total}`}</Text>
    </View>
  );
}

export function MobileContentUploadProgressCard({
  onCancel,
  onChooseFiles,
  onDismiss,
  onPause,
  onReselect,
  onResume,
  onRetry,
  snapshot,
}: {
  onCancel?: (id: string) => void;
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
  const transferPercent =
    displayItem.totalSizeBytes > 0
      ? Math.min(
          1,
          Math.max(
            0,
            displayItem.committedSizeBytes / displayItem.totalSizeBytes,
          ),
        )
      : 0;
  const status = failed
    ? formatMessage(getUploadErrorDescriptor(displayItem))
    : complete
      ? t("sources:uploads.progress.completeTitle")
      : ["uploading", "paused"].includes(displayItem.phase) &&
          displayItem.totalSizeBytes > 0
        ? `${phaseLabel(displayItem.phase, t)} · ${formatter.formatNumber(transferPercent, { style: "percent", maximumFractionDigits: 0 })}`
        : phaseLabel(displayItem.phase, t);
  const statusWithPosition =
    !failed && snapshot.totalCount > 1 ? `${status} · ${position}` : status;

  return (
    <View
      accessibilityLiveRegion="polite"
      style={themedStyles.card}
      testID="mobile-content-upload-progress"
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <StateTransition
          stateKey={`${displayItem.id}:${complete}`}
          animate={complete}
        >
          <MobileUploadQueueRing
            key={`${displayItem.id}:${displayItem.attempt}`}
            committedSizeBytes={displayItem.committedSizeBytes}
            current={current}
            failed={failed}
            phase={displayItem.phase}
            ready={complete}
            total={snapshot.totalCount}
            totalSizeBytes={displayItem.totalSizeBytes}
          />
        </StateTransition>
      </View>
      <View
        accessible
        accessibilityLabel={displayItem.name}
        accessibilityValue={{ text: statusWithPosition }}
        style={themedStyles.copy}
      >
        <Text numberOfLines={1} style={themedStyles.filename}>
          {displayItem.name}
        </Text>
        {!["uploading", "paused"].includes(displayItem.phase) ? (
          <StateTransition stateKey={`${displayItem.id}:${displayItem.phase}`}>
            <Text numberOfLines={2} style={themedStyles.status}>
              {status}
            </Text>
          </StateTransition>
        ) : null}
      </View>
      {displayItem.phase === "reselect" && onReselect ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => onReselect(displayItem.id)}
          style={themedStyles.action}
        >
          <FileUp color={colors.text.primary} size={14} />
          <Text style={themedStyles.actionText}>
            {t("sources:uploads.actions.reselect")}
          </Text>
        </Pressable>
      ) : null}
      {displayItem.phase === "uploading" && onPause ? (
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
      {displayItem.phase === "paused" && onResume ? (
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
      {["uploading", "paused", "reselect"].includes(displayItem.phase) &&
      displayItem.contentKind !== "reading" &&
      onCancel ? (
        <Pressable
          accessibilityLabel={t("common:actions.cancel")}
          accessibilityRole="button"
          hitSlop={6}
          onPress={() => onCancel(displayItem.id)}
          style={themedStyles.control}
        >
          <X color={colors.text.muted} size={16} />
        </Pressable>
      ) : null}
      {failed ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (displayItem.retryable) onRetry(displayItem.id);
            else onChooseFiles();
          }}
          style={themedStyles.action}
        >
          {displayItem.retryable ? (
            <RotateCcw color={colors.text.primary} size={14} />
          ) : (
            <FileUp color={colors.text.primary} size={14} />
          )}
          <Text style={themedStyles.actionText}>
            {t(
              displayItem.retryable
                ? "sources:uploads.actions.retry"
                : "sources:uploads.actions.chooseAnother",
            )}
          </Text>
        </Pressable>
      ) : null}
      {!snapshot.isActive ? (
        <Pressable
          accessibilityLabel={t("sources:uploads.actions.dismiss")}
          accessibilityRole="button"
          hitSlop={6}
          onPress={onDismiss}
          style={themedStyles.dismiss}
        >
          <X color={colors.text.muted} size={16} />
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
  if (snapshot.totalCount === 0) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[
        themedStyles.root,
        { bottom: Math.max(safeAreaBottom + 12, bottomOffset) },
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
    </View>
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
      end: 12,
      position: "absolute",
      start: 12,
      zIndex: 900,
    },
    card: {
      ...floatingGlassSurface,
      alignItems: "center",
      borderCurve: "continuous",
      borderRadius: 20,
      borderWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 10,
      maxWidth: 360,
      minHeight: 62,
      paddingHorizontal: 10,
      paddingVertical: 9,
      width: "100%",
      ...shadows.soft,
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
      height: 40,
      justifyContent: "center",
      width: 36,
    },
  }),
);
