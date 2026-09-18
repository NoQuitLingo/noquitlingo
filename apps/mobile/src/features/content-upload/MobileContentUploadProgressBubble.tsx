import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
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

const UPLOAD_RING_SIZE = 44;
const UPLOAD_RING_RADIUS = 18;
const UPLOAD_RING_CIRCUMFERENCE = 2 * Math.PI * UPLOAD_RING_RADIUS;

function isSettledUploadPhase(phase: ContentUploadQueueItem["phase"]): boolean {
  return phase === "ready" || phase === "failed" || phase === "removed";
}

function getUploadErrorDescriptor(
  item: ContentUploadQueueItem,
): MessageDescriptor {
  if (item.failure) {
    return getActionFailureFeedback(item.failure, {
      titleDescriptor: describeMessage("sources:uploads.errors.title"),
      messageDescriptor: describeMessage(
        "sources:uploads.errors.defaultMessage",
      ),
    }).messageDescriptor;
  }

  const code = item.upload?.error?.code ?? "";
  if (code === "content_upload.protected_file") {
    return describeMessage("sources:uploads.errors.protectedFile");
  }
  if (
    code === "content_upload.unsupported_format" ||
    code === "content_upload.format_mismatch" ||
    code === "content_upload.unsafe_archive" ||
    code === "content_upload.empty" ||
    code.startsWith("content_upload.invalid_")
  ) {
    return describeMessage("sources:uploads.errors.invalidFile");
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
  }
}

function MobileUploadQueueRing({
  current,
  failed,
  finished,
  phase,
  ready,
  total,
}: {
  current: number;
  failed: boolean;
  finished: number;
  phase: ContentUploadQueueItem["phase"];
  ready: boolean;
  total: number;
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

  const phaseFraction =
    phase === "waiting"
      ? 0.05
      : phase === "uploading"
        ? 0.2
        : phase === "queued"
          ? 0.35
          : phase === "validating"
            ? 0.6
            : phase === "indexing"
              ? 0.8
              : 0;
  const progress =
    total > 0 ? Math.min(1, (finished + phaseFraction) / total) : 0;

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
        <Circle
          cx={UPLOAD_RING_SIZE / 2}
          cy={UPLOAD_RING_SIZE / 2}
          fill="none"
          r={UPLOAD_RING_RADIUS}
          stroke={colors.action.primaryBg}
          strokeDasharray={UPLOAD_RING_CIRCUMFERENCE}
          strokeDashoffset={UPLOAD_RING_CIRCUMFERENCE * (1 - progress)}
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
  onChooseFiles,
  onDismiss,
  onRetry,
  snapshot,
}: {
  onChooseFiles: () => void;
  onDismiss: () => void;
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
  const failedItem = snapshot.items.find(
    (item) => item.phase === "failed" || item.phase === "removed",
  );
  const displayItem =
    activeItem ?? failedItem ?? snapshot.items[snapshot.items.length - 1];
  if (!displayItem) return null;

  const itemIndex = snapshot.items.findIndex(
    (item) => item.id === displayItem.id,
  );
  const current = Math.max(1, itemIndex + 1);
  const failed =
    displayItem.phase === "failed" || displayItem.phase === "removed";
  const complete = !snapshot.isActive && snapshot.failedCount === 0;
  const position = `${formatter.formatNumber(current)}/${formatter.formatNumber(
    snapshot.totalCount,
  )}`;
  const status = failed
    ? formatMessage(getUploadErrorDescriptor(displayItem))
    : complete
      ? t("sources:uploads.progress.completeTitle")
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
        <MobileUploadQueueRing
          current={current}
          failed={failed}
          finished={snapshot.finishedCount}
          phase={displayItem.phase}
          ready={complete}
          total={snapshot.totalCount}
        />
      </View>
      <View style={themedStyles.copy}>
        <Text numberOfLines={1} style={themedStyles.filename}>
          {displayItem.name}
        </Text>
        <Text numberOfLines={2} style={themedStyles.status}>
          {statusWithPosition}
        </Text>
      </View>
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
  onChooseFiles,
  onDismiss,
  onRetry,
  safeAreaBottom = 0,
  snapshot,
}: {
  bottomOffset?: number;
  onChooseFiles: () => void;
  onDismiss: () => void;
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
        onChooseFiles={onChooseFiles}
        onDismiss={onDismiss}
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
  const { chooseFiles, clearSettled, retry } = useMobileContentUploadActions();

  return (
    <MobileContentUploadProgressBubbleView
      bottomOffset={bottomOffset}
      onChooseFiles={() => void chooseFiles()}
      onDismiss={clearSettled}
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
    dismiss: {
      alignItems: "center",
      borderRadius: 999,
      height: 40,
      justifyContent: "center",
      width: 36,
    },
  }),
);
