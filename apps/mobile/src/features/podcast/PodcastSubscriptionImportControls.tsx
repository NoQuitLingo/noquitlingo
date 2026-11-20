import { useEffect, useLayoutEffect, useState } from "react";
import { ActivityIndicator, Modal, Platform, Text, View } from "react-native";
import { Upload } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { IconButton } from "../../components/ui/IconButton";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { PodcastImportReportSurface } from "./PodcastImportReportSurface";
import type { PodcastSubscriptionImportResult } from "./usePodcastSubscriptionFileImport";

export function PodcastSubscriptionImportButton({
  onPress,
  disabled,
  busy,
  className,
}: {
  onPress: () => void;
  disabled?: boolean;
  busy: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  return (
    <IconButton
      accessibilityLabel={t("podcast:actions.importSubscriptions")}
      busy={busy}
      disabled={disabled || busy}
      onPress={onPress}
      className={className}
      style={style.toolbarButton}
      icon={<Upload size={14} color={colors.text.muted} />}
    />
  );
}

export function PodcastSubscriptionImportFeedback({
  importing,
  result,
  closeResult,
}: {
  importing: boolean;
  result: PodcastSubscriptionImportResult | null;
  closeResult: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const [waitingForProgressDismissal, setWaitingForProgressDismissal] =
    useState(false);
  useLayoutEffect(() => {
    // UIKit can present the alert once the import progress modal has closed.
    if (Platform.OS === "ios" && importing)
      setWaitingForProgressDismissal(true);
  }, [importing]);

  const alert = result?.kind === "alert" ? result.alert : null;
  useEffect(() => {
    if (!alert || importing || waitingForProgressDismissal) return;

    const controller = new AbortController();
    void showNativeAlert({ ...alert, signal: controller.signal }).then(() => {
      if (!controller.signal.aborted) closeResult();
    });
    return () => controller.abort();
  }, [alert, closeResult, importing, waitingForProgressDismissal]);

  const report = result?.kind === "report" ? result.report : null;

  return (
    <>
      <Modal
        visible={importing}
        transparent
        animationType="fade"
        onDismiss={() => setWaitingForProgressDismissal(false)}
        onRequestClose={() => undefined}
      >
        <View
          accessibilityViewIsModal
          className="flex-1 items-center justify-center px-6"
          style={style.scrim}
        >
          <View
            className="w-full rounded-2xl border border-border-default bg-surface-card p-5"
            style={style.progressCard}
          >
            <View className="flex-row items-center">
              <ActivityIndicator
                accessibilityLabel={t("podcast:import.importingA11y")}
                size="small"
                color={colors.text.primary}
              />
              <Text
                accessibilityLiveRegion="polite"
                className="ml-3 flex-shrink text-text-primary font-semibold"
              >
                {t("podcast:import.importing")}
              </Text>
            </View>
          </View>
        </View>
      </Modal>

      <NativeBottomSheet
        visible={Boolean(report)}
        onDismiss={closeResult}
        snapPoints={["65%", "100%"]}
        backdropTestID="opml-import-report-backdrop"
        testID="opml-import-report-sheet"
      >
        {report ? (
          <PodcastImportReportSurface report={report} onClose={closeResult} />
        ) : null}
      </NativeBottomSheet>
    </>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  toolbarButton: { borderRadius: 999 },
  progressCard: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
  },
  scrim: { backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.4) },
}));
