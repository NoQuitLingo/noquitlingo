import { useCallback, useState, useSyncExternalStore } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type {
  ConsentSnapshot,
  UsageAnalytics,
} from "@lumoralingo/shared/telemetry";
import { getMobileUsageAnalytics } from "../../telemetry/usageAnalytics";
import { ExpoSettingsSwitch } from "./ExpoSettingsControls";

const OFF: ConsentSnapshot = {
  decision: "unset",
  available: false,
  collecting: false,
  error: null,
};

export function UsageAnalyticsPanel({
  runtime,
}: {
  runtime?: UsageAnalytics | null;
}) {
  const owner = runtime === undefined ? getMobileUsageAnalytics() : runtime;
  const { t } = useI18n();
  const [noticeError, setNoticeError] = useState(false);
  const subscribe = useCallback(
    (listener: () => void) => owner?.consent.subscribe(listener) ?? (() => {}),
    [owner],
  );
  const getSnapshot = useCallback(
    () => owner?.consent.snapshot() ?? OFF,
    [owner],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => OFF);
  const disclosure = owner?.getDisclosure();
  const available = snapshot.available && Boolean(disclosure);
  const showDetails =
    available || snapshot.decision !== "unset" || snapshot.error !== null;

  return (
    <View className="mb-8" testID="settings-usage-analytics">
      <Text
        accessibilityRole="header"
        className="self-start text-text-primary text-lg font-serif font-bold mb-4"
      >
        {t("settings:usageAnalytics.title")}
      </Text>
      <View className="flex-row items-center gap-3 py-4">
        <View className="flex-1 items-start">
          <Text className="text-text-primary font-medium">
            {t("settings:usageAnalytics.label")}
          </Text>
          <Text
            className={
              showDetails
                ? "text-text-muted text-sm leading-5 mt-1"
                : "text-text-muted text-xs leading-5 mt-1"
            }
          >
            {showDetails
              ? t("settings:usageAnalytics.description")
              : t("settings:usageAnalytics.unavailable")}
          </Text>
        </View>
        <ExpoSettingsSwitch
          label={t("settings:usageAnalytics.label")}
          testID="settings-usage-analytics-switch"
          value={available && snapshot.decision === "granted"}
          disabled={!available}
          onValueChange={(enabled) => {
            if (available) void owner?.choose(enabled ? "granted" : "denied");
          }}
        />
      </View>
      {available && disclosure ? (
        <View>
          <Text className="self-start text-text-secondary text-sm leading-5">
            {t("settings:usageAnalytics.recipient", {
              recipient: disclosure.recipient,
              origin: disclosure.captureOrigin,
            })}
          </Text>
          <Pressable
            accessibilityRole="link"
            className="min-h-12 justify-center py-3"
            onPress={() => {
              setNoticeError(false);
              void Linking.openURL(disclosure.privacyNotice).catch(() =>
                setNoticeError(true),
              );
            }}
          >
            <Text className="self-start text-action-primary-bg text-sm underline">
              {t("settings:usageAnalytics.privacyNotice")}
            </Text>
          </Pressable>
          {noticeError ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              className="text-text-secondary text-sm leading-5 mb-3"
            >
              {t("settings:usageAnalytics.privacyNoticeError")}
            </Text>
          ) : null}
        </View>
      ) : showDetails ? (
        <Text className="text-text-muted text-sm leading-5 mb-3">
          {t("settings:usageAnalytics.unavailable")}
        </Text>
      ) : null}
      {showDetails && (
        <Text className="self-start text-text-muted text-sm leading-5">
          {t("settings:usageAnalytics.retention")}
        </Text>
      )}
      {snapshot.error ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-text-secondary text-sm leading-5 mt-3"
        >
          {t(
            snapshot.error === "storage"
              ? "settings:usageAnalytics.storageError"
              : "settings:usageAnalytics.sdkError",
          )}
        </Text>
      ) : null}
    </View>
  );
}
