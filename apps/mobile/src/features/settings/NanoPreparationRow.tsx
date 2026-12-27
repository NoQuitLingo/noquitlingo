import { ActivityIndicator, Text, View } from "react-native";
import { CircleCheck, Clock3, Download, RotateCw } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  isNanoPreparing,
  nanoPreparationMessage,
  type NanoPreparationController,
} from "@noquitlingo/shared/speech/nano/preparation";
import { useNanoPreparation } from "@noquitlingo/shared/speech/nano/use-preparation";
import { nativeNanoPreparation } from "../../services/NanoSpeechService";
import { TransferProgressBar } from "../../components/ui/TransferProgressBar";
import { StyledPressable } from "../../components/ui/StyledPressable";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

/** Compact, neutral asset subrow. Saved status is information, never a disclosure. */
export function NanoPreparationRow({
  controller = nativeNanoPreparation,
}: {
  controller?: NanoPreparationController;
}) {
  const state = useNanoPreparation(controller);
  const { t, formatter, formatMessage } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const busy = isNanoPreparing(state.status);
  const actionable = state.status === "idle" || state.status === "error";
  const progress = state.totalBytes
    ? state.completedBytes / state.totalBytes
    : 0;
  const label =
    state.status === "error"
      ? t("settings:lookupPronunciation.preparationRetryNeeded")
      : formatMessage(nanoPreparationMessage(state.status, state.persistent));
  const summary = busy
    ? t("settings:lookupPronunciation.preparationProgress", {
        completed: formatter.formatFileSize(state.completedBytes),
        total: formatter.formatFileSize(state.totalBytes),
      })
    : state.status === "idle"
      ? t("settings:lookupPronunciation.preparationDownloadSize", {
          size: formatter.formatFileSize(state.totalBytes),
        })
      : label;
  const Icon =
    state.status === "ready"
      ? state.persistent
        ? CircleCheck
        : Clock3
      : state.status === "error"
        ? RotateCw
        : Download;
  return (
    <View style={themedStyles.row} testID="settings-nano-preparation-row">
      <View style={themedStyles.content}>
        <View style={themedStyles.summary}>
          <Text style={themedStyles.text}>
            {t("settings:lookupPronunciation.preparationTitle")}
          </Text>
          <Text accessibilityLabel={label} style={themedStyles.text}>
            {summary}
          </Text>
        </View>
        {busy && (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel={label}
            accessibilityValue={{
              min: 0,
              max: 100,
              now: Math.round(progress * 100),
            }}
            style={themedStyles.progress}
          >
            <TransferProgressBar progress={progress} />
          </View>
        )}
      </View>
      {actionable ? (
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={t(
            state.status === "error"
              ? "settings:lookupPronunciation.preparationRetry"
              : "settings:lookupPronunciation.preparationStart",
          )}
          onPress={() => {
            void controller.retry();
          }}
          style={({ pressed }) => [
            themedStyles.action,
            pressed && themedStyles.actionPressed,
          ]}
        >
          <Icon size={16} color={colors.text.muted} />
        </StyledPressable>
      ) : (
        <View style={themedStyles.indicator}>
          {busy ? (
            <ActivityIndicator size="small" color={colors.text.muted} />
          ) : (
            <Icon size={14} color={colors.text.muted} />
          )}
        </View>
      )}
    </View>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  row: {
    marginStart: 32,
    marginVertical: 6,
    paddingStart: 12,
    minHeight: 32,
    borderStartWidth: 1,
    borderColor: colors.border.subtle,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  indicator: {
    width: 44,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  content: { flex: 1, minWidth: 0, gap: 5 },
  summary: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    rowGap: 2,
  },
  text: { fontSize: 12, lineHeight: 16, color: colors.text.muted },
  progress: { paddingBottom: 3 },
  action: {
    height: 44,
    width: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
  },
  actionPressed: { backgroundColor: colors.surface.cardHover },
}));
