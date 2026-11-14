import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  flushPendingPodcastClipUploads,
  getPendingPodcastClipUploadCount,
} from "../podcast/podcastClipUploadQueue";
import { getActiveMobilePersistenceScope } from "../../lib/persistenceScope";
import { mobileMMKV } from "../../lib/mmkvStorage";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

export function ReviewPodcastUploadStatus() {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const [scope, setScope] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const current = authService.captureLocalAdmissionGuard();
    void getActiveMobilePersistenceScope().then((value) => {
      if (!cancelled && current()) {
        setScope(value.scopeId);
        setPending(getPendingPodcastClipUploadCount(value.scopeId));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!scope) return;
    const subscription = mobileMMKV.addOnValueChangedListener((key) => {
      if (key.startsWith("podcast-clip-upload-outbox:"))
        setPending(getPendingPodcastClipUploadCount(scope));
    });
    return () => subscription.remove();
  }, [scope]);
  if (!pending) return null;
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
      <Text style={{ color: colors.text.secondary, fontSize: 12 }}>
        {t("learning:reviewHub.podcast.pendingSync", {
          count: pending,
          formattedCount: formatter.formatNumber(pending),
        })}
      </Text>
      <Pressable
        disabled={busy || !scope}
        onPress={() => {
          if (!scope) return;
          const current = authService.captureLocalAdmissionGuard();
          setBusy(true);
          void flushPendingPodcastClipUploads(scope)
            .catch((error) =>
              reportMobileActionFailure(error, {
                operation: "podcast.clips.sync.retry",
              }),
            )
            .finally(() => {
              if (current()) {
                setBusy(false);
                setPending(getPendingPodcastClipUploadCount(scope));
              }
            });
        }}
        style={{ minHeight: 44, justifyContent: "center" }}
      >
        {busy ? (
          <ActivityIndicator />
        ) : (
          <Text style={{ color: colors.action.primaryBg, fontSize: 12 }}>
            {t("podcast:clip.retrySync")}
          </Text>
        )}
      </Pressable>
    </View>
  );
}
