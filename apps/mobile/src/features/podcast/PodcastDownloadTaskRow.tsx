import { Pressable, StyleSheet, Text, View } from "react-native";
import { AlertCircle, Pause, RefreshCw, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { StateTransition } from "../../components/ui/StateTransition";
import { TransferProgressBar } from "../../components/ui/TransferProgressBar";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

export type PodcastDownloadTaskStatus =
  "pending" | "downloading" | "paused" | "error";

const styles = createThemedStyles(({ colors }) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    paddingVertical: 4,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border.subtle,
  },
  cover: { height: 32, width: 32, borderRadius: 6 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  title: {
    color: colors.text.primary,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  status: { flexDirection: "row", alignItems: "center", gap: 4 },
  statusText: {
    color: colors.text.secondary,
    fontSize: 11,
    lineHeight: 16,
    flexShrink: 1,
  },
  failedText: { color: colors.status.error },
  actions: { flexDirection: "row", alignItems: "center" },
  action: {
    width: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
}));

/** Compact download status and actions shared by the library and Storybook. */
export function PodcastDownloadTaskRow({
  title,
  artworkUris,
  status,
  progress,
  onRetry,
  onCancel,
  errorCode,
  testID,
}: {
  title: string;
  artworkUris?: readonly (string | null | undefined)[];
  status: PodcastDownloadTaskStatus;
  progress: number;
  onRetry: () => void;
  onCancel: () => void;
  errorCode?: string;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const s = useThemedStyles(styles);
  const failed = status === "error";
  const insecureAudio = failed && errorCode === "insecure_audio_source";
  const paused = status === "paused";
  const showProgress = status === "downloading" || paused;
  const fraction = Number.isFinite(progress)
    ? Math.min(1, Math.max(0, progress))
    : 0;
  const percent = formatter.formatNumber(fraction, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  const statusLabel = insecureAudio
    ? t("podcast:audioSecurity.status")
    : failed
      ? t("podcast:feed.episodeState.downloadFailed")
      : paused
        ? t("podcast:feed.episodeState.downloadPaused")
        : status === "pending"
          ? t("podcast:player.download.queued")
          : t("podcast:feed.episodeState.downloading", { progress: percent });

  return (
    <View style={s.row} testID={testID}>
      <PodcastArtworkImage
        uris={artworkUris}
        style={s.cover}
        fallbackIconSize={16}
      />
      <View style={s.body}>
        <Text style={s.title} numberOfLines={1} accessibilityLabel={title}>
          {title}
        </Text>
        <View
          style={s.status}
          accessible={showProgress}
          accessibilityRole={showProgress ? "progressbar" : undefined}
          accessibilityLabel={
            showProgress
              ? t("podcast:downloads.progress", { title })
              : undefined
          }
          accessibilityValue={
            showProgress
              ? {
                  min: 0,
                  max: 100,
                  now: Math.round(fraction * 100),
                  text: paused ? `${statusLabel} · ${percent}` : statusLabel,
                }
              : undefined
          }
        >
          <StateTransition
            stateKey={status}
            style={[s.status, { flexShrink: 1 }]}
          >
            {failed ? (
              <AlertCircle size={11} color={colors.status.error} />
            ) : paused ? (
              <Pause size={11} color={colors.text.muted} />
            ) : null}
            <Text
              style={[s.statusText, failed && s.failedText]}
              numberOfLines={1}
              accessibilityLiveRegion={failed ? "polite" : "none"}
            >
              {statusLabel}
              {paused ? ` · ${percent}` : ""}
            </Text>
          </StateTransition>
        </View>
        {showProgress ? (
          <TransferProgressBar
            progress={fraction}
            testID="download-transfer-progress"
          />
        ) : null}
      </View>
      <View style={s.actions}>
        {(failed && !insecureAudio) || paused ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("podcast:actions.retryDownload", { title })}
            onPress={onRetry}
            style={s.action}
          >
            <RefreshCw size={16} color={colors.text.primary} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("podcast:actions.cancelDownload", { title })}
          onPress={onCancel}
          style={s.action}
        >
          <X size={15} color={colors.text.muted} />
        </Pressable>
      </View>
    </View>
  );
}
