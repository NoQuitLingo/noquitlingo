import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  updateAction,
  useUpdateDetails,
  type ApkUpdateSession,
} from "../updates/ApkUpdates";
import {
  ExpoSettingsSegmentedControl,
  ExpoSettingsSwitch,
  SettingsActionButton,
} from "./ExpoSettingsControls";

export function ApkUpdateSettings({ updates }: { updates: ApkUpdateSession }) {
  const { t } = useI18n();
  const { controller } = updates;
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { title, body } = useUpdateDetails(state);
  const { phase, version } = state;
  const installing = phase === "downloading" || phase === "installing";
  return (
    <View className="gap-3 py-4">
      <Text
        accessibilityRole="header"
        className="text-lg font-serif font-bold text-text-primary"
      >
        {t("settings:updates.title")}
      </Text>
      <View className="flex-row items-center gap-3">
        <Text className="min-w-0 flex-1 text-base font-medium text-text-primary">
          {t("settings:updates.automatic")}
        </Text>
        <ExpoSettingsSwitch
          label={t("settings:updates.automatic")}
          value={state.automatic}
          disabled={installing}
          onValueChange={(enabled) =>
            void updateAction(controller, { type: "automatic", enabled })
          }
        />
      </View>
      {state.channels.length > 1 ? (
        <View className="gap-2">
          <Text className="text-base font-medium text-text-primary">
            {t("settings:updates.channel")}
          </Text>
          <ExpoSettingsSegmentedControl
            value={state.channel}
            options={state.channels.map((channel) => ({
              value: channel,
              label: t(
                channel === "stable"
                  ? "settings:updates.stable"
                  : "settings:updates.preview",
              ),
            }))}
            enabled={!installing}
            onValueChange={(channel) =>
              void updateAction(controller, { type: "channel", channel })
            }
          />
        </View>
      ) : null}
      {title ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-base font-semibold text-text-primary"
        >
          {title}
        </Text>
      ) : null}
      {body ? (
        <Text selectable className="text-sm leading-5 text-text-secondary">
          {body}
        </Text>
      ) : null}
      {version && phase === "available" ? (
        <SettingsActionButton
          label={t("settings:updates.update")}
          variant="primary"
          onPress={() =>
            void updateAction(controller, { type: "install", version })
          }
        />
      ) : null}
      <SettingsActionButton
        label={t(
          phase === "checking"
            ? "settings:updates.checking"
            : phase === "downloading"
              ? "settings:updates.downloading"
              : phase === "installing"
                ? "settings:updates.installing"
                : "settings:updates.check",
        )}
        loading={phase === "checking" || installing}
        onPress={() => void updateAction(controller, { type: "check" })}
      />
    </View>
  );
}
