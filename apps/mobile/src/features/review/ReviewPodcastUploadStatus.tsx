import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { authService } from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../components/ui/nativeNotice";
import {
  flushPendingPodcastClipUploads,
  getPodcastClipUploadStatus,
  subscribePodcastClipUploadStatus,
} from "../podcast/podcastClipUploadQueue";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

export type PodcastClipUploadStatus = ReturnType<
  typeof getPodcastClipUploadStatus
>;

const noticedSyncs = new WeakSet<object>();

export function usePodcastClipUploadStatus(focused: boolean) {
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const [status, setStatus] = useState<PodcastClipUploadStatus | null>(null);
  useEffect(() => {
    if (!focused || !scopeKey) return;
    const initial = getPodcastClipUploadStatus(scopeKey);
    setStatus(initial);

    // Count a notice once it appears for this sync, even across screen mounts.
    const { activeSync } = initial;
    const noticeId =
      initial.pending > 0 && activeSync && !noticedSyncs.has(activeSync)
        ? showNativeNotice({
            message: message("learning:reviewHub.podcast.uploading"),
            showIcon: false,
            placement: "top",
            durationMs: 3000,
            onPresented: () => {
              noticedSyncs.add(activeSync);
            },
          })
        : null;
    const dismissNotice = () => {
      if (noticeId !== null) dismissNativeNotice(noticeId);
    };
    const unsubscribe = subscribePodcastClipUploadStatus(scopeKey, () => {
      const next = getPodcastClipUploadStatus(scopeKey);
      setStatus(next);
      if (!next.pending || next.activeSync !== activeSync) dismissNotice();
    });
    return () => {
      unsubscribe();
      dismissNotice();
    };
  }, [focused, scopeKey]);
  return status?.scopeKey === scopeKey ? status : null;
}

export function ReviewPodcastUploadStatus({
  status,
}: {
  status: PodcastClipUploadStatus | null;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  if (!status?.pending || status.activeSync) return null;
  const { scopeKey } = status;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        minHeight: 44,
        paddingHorizontal: 12,
      }}
    >
      <Text
        accessibilityLiveRegion="polite"
        style={{ color: colors.text.secondary, flexShrink: 1, fontSize: 14 }}
      >
        {t("learning:reviewHub.podcast.uploadPending")}
      </Text>
      <RetryIconButton
        accessibilityLabel={t("podcast:clip.retryUploads")}
        onPress={() => {
          const current = authService.captureLocalAdmissionGuard();
          void flushPendingPodcastClipUploads(scopeKey).catch((error) => {
            if (current())
              reportMobileActionFailure(error, {
                operation: "podcast.clips.sync.retry",
              });
          });
        }}
      />
    </View>
  );
}
