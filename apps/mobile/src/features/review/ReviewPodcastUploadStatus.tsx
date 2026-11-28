import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  flushPendingPodcastClipUploads,
  getPodcastClipUploadStatus,
  subscribePodcastClipUploadStatus,
} from "../podcast/podcastClipUploadQueue";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

type UploadStatus = ReturnType<typeof getPodcastClipUploadStatus>;

export function usePodcastClipUploadStatus(enabled: boolean) {
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const [status, setStatus] = useState<UploadStatus | null>(null);
  useEffect(() => {
    if (!enabled || !scopeKey) return;
    const update = () => setStatus(getPodcastClipUploadStatus(scopeKey));
    const unsubscribe = subscribePodcastClipUploadStatus(scopeKey, update);
    update();
    return unsubscribe;
  }, [enabled, scopeKey]);
  return enabled && status?.scopeKey === scopeKey ? status : null;
}

export function ReviewPodcastUploadStatus({
  status,
}: {
  status: UploadStatus | null;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  if (!status?.pending) return null;
  const { pending, scopeKey, syncing } = status;
  return (
    <View
      style={{
        padding: 12,
        marginBottom: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.border.default,
        backgroundColor: colors.surface.card,
      }}
    >
      <View
        style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
        accessibilityState={{ busy: syncing }}
      >
        {syncing ? <ActivityIndicator color={colors.text.secondary} /> : null}
        <Text style={{ color: colors.text.secondary, fontSize: 12 }}>
          {t("learning:reviewHub.podcast.pendingSync", {
            count: pending,
            formattedCount: formatter.formatNumber(pending),
          })}
        </Text>
      </View>
      {syncing ? null : (
        <Pressable
          onPress={() => {
            const current = authService.captureLocalAdmissionGuard();
            void flushPendingPodcastClipUploads(scopeKey).catch((error) => {
              if (current())
                reportMobileActionFailure(error, {
                  operation: "podcast.clips.sync.retry",
                });
            });
          }}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text style={{ color: colors.action.primaryBg, fontSize: 12 }}>
            {t("podcast:clip.retrySync")}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
