import { useEffect, useRef } from "react";
import { Text, View } from "react-native";
import { Database, RefreshCw } from "lucide-react-native";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  CLIENT_CACHE_CATEGORY_MESSAGES,
  clientCacheClearMessage,
  useClientCacheSettings,
  type ClientCacheClearTarget,
  type ClientCacheSettingsOwners,
} from "@noquitlingo/shared";
import {
  getMobileClientCache,
  getMobileMediaCache,
  getMobilePageImageCache,
} from "../../lib/mobileClientCache";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { createThemedStyles } from "../../theme/mobileTheme";
import { SettingsActionButton } from "./ExpoSettingsControls";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

const styles = createThemedStyles(({ colors }) => ({
  row: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border.subtle,
  },
}));

export function ClientCacheSettingsPanel({
  owners,
}: {
  owners?: ClientCacheSettingsOwners;
}) {
  const { t } = useI18n();
  const cache = owners?.cache ?? getMobileClientCache();
  const { data, actions } = useClientCacheSettings(
    owners ?? {
      cache,
      covers: getMobileMediaCache(),
      pages: getMobilePageImageCache(),
    },
  );
  const confirmation = useRef<AbortController | null>(null);
  useEffect(() => {
    const unsubscribe = cache.subscribe((change) => {
      if (change.kind === "scope") confirmation.current?.abort();
    });
    return () => {
      unsubscribe();
      confirmation.current?.abort();
    };
  }, [cache]);
  const clear = (target: ClientCacheClearTarget) => {
    void actions.clear(target, () => {
      const controller = new AbortController();
      confirmation.current = controller;
      const category = t(CLIENT_CACHE_CATEGORY_MESSAGES[target]);
      return confirmNativeDialog({
        title: describeMessage("settings:clientCache.clearTitle", { category }),
        message: describeMessage(clientCacheClearMessage(target), { category }),
        confirmLabel: describeMessage("common:actions.clear"),
        role: "destructive",
        signal: controller.signal,
      }).finally(() => {
        if (confirmation.current === controller) confirmation.current = null;
      });
    });
  };
  return (
    <ClientCacheSettingsPanelView
      data={data}
      onRefresh={() => {
        void actions.refresh();
      }}
      onClear={clear}
    />
  );
}

export type ClientCacheSettingsViewData = ReturnType<
  typeof useClientCacheSettings
>["data"];

export function ClientCacheSettingsPanelView({
  data,
  onRefresh,
  onClear,
}: {
  data: ClientCacheSettingsViewData;
  onRefresh: () => void;
  onClear: (target: ClientCacheClearTarget) => void;
}) {
  const themed = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const busy = data.busy !== null;
  return (
    <View className="mb-8" testID="settings-client-cache">
      <Text
        accessibilityRole="header"
        className="text-text-primary text-lg font-serif font-bold mb-4"
      >
        {t("settings:clientCache.title")}
      </Text>
      <View className="flex-row items-center gap-3 py-4" style={themed.row}>
        <Database size={20} color={colors.text.muted} />
        <View className="flex-1">
          <Text className="text-text-primary font-medium">
            {t("settings:clientCache.categories.all")}
          </Text>
          <Text className="text-text-muted text-xs leading-5 mt-1">
            {t("settings:clientCache.usage", {
              used:
                data.totalUsedBytes === null
                  ? t(
                      data.status === "loading"
                        ? "common:status.loading"
                        : "settings:clientCache.unknown",
                    )
                  : formatter.formatFileSize(data.totalUsedBytes),
              limit: formatter.formatFileSize(data.totalLimitBytes),
            })}
          </Text>
        </View>
        <SettingsActionButton
          accessibilityLabel={t("settings:clientCache.clearAll")}
          disabled={data.status === "loading" && data.rows.length === 0}
          label={t("common:actions.clear")}
          loading={busy}
          onPress={() => onClear("all")}
          size="sm"
          variant="secondary"
        />
      </View>
      {data.feedback ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-text-muted text-xs leading-5 mt-3"
        >
          {t(
            data.feedback === "cleared"
              ? "settings:clientCache.cleared"
              : "settings:clientCache.failure",
          )}
        </Text>
      ) : null}
      {data.status === "unavailable" ? (
        <View className="mt-3 gap-2 items-start">
          <Text
            accessibilityLiveRegion="polite"
            className="text-text-muted text-xs leading-5"
          >
            {t("settings:clientCache.unavailable")}
          </Text>
          <SettingsActionButton
            disabled={busy}
            icon={<RefreshCw size={14} color={colors.text.primary} />}
            label={t("common:actions.refresh")}
            onPress={onRefresh}
            size="sm"
            variant="secondary"
          />
        </View>
      ) : null}
    </View>
  );
}
