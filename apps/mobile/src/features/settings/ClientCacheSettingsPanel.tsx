import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  CLIENT_CACHE_CATEGORY_MESSAGES,
  clientCacheClearMessage,
  useClientCacheSettings,
  type ClientCacheClearTarget,
  type ClientCacheSettingsOwners,
} from "@lumoralingo/shared";
import {
  getMobileClientCache,
  getMobileClientCacheDiagnostics,
  getMobileMediaCache,
  getMobilePageImageCache,
} from "../../lib/mobileClientCache";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

const styles = createThemedStyles(({ colors }) => ({
  section: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.subtle,
    borderWidth: 1,
    borderRadius: 16,
    borderCurve: "continuous",
    marginTop: 20,
    padding: 16,
    gap: 12,
  },
  title: { color: colors.text.primary, fontSize: 18, fontWeight: "700" },
  label: { color: colors.text.primary, fontSize: 14, fontWeight: "600" },
  detail: { color: colors.text.muted, fontSize: 12, lineHeight: 19 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderTopColor: colors.border.subtle,
    borderTopWidth: 1,
    paddingTop: 12,
  },
  rowContent: { flex: 1, gap: 4 },
  diagnostics: { gap: 8 },
  busyStatus: { flexDirection: "row", alignItems: "center", gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  button: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.subtle,
    borderWidth: 1,
    borderRadius: 10,
    borderCurve: "continuous",
    paddingHorizontal: 12,
    paddingVertical: 12,
    minHeight: 44,
    justifyContent: "center",
  },
  disabled: { opacity: 0.5 },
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
      diagnostics: getMobileClientCacheDiagnostics(),
    },
  );
  const confirmation = useRef<AbortController | null>(null);
  const [advanced, setAdvanced] = useState(false);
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
        signal: controller.signal,
      }).finally(() => {
        if (confirmation.current === controller) confirmation.current = null;
      });
    });
  };
  return (
    <ClientCacheSettingsPanelView
      data={data}
      advanced={advanced}
      onRefresh={() => {
        void actions.refresh();
      }}
      onClear={clear}
      onToggleAdvanced={() => setAdvanced((current) => !current)}
    />
  );
}

export type ClientCacheSettingsViewData = ReturnType<
  typeof useClientCacheSettings
>["data"];

export function ClientCacheSettingsPanelView({
  data,
  advanced,
  onRefresh,
  onClear,
  onToggleAdvanced,
}: {
  data: ClientCacheSettingsViewData;
  advanced: boolean;
  onRefresh: () => void;
  onClear: (target: ClientCacheClearTarget) => void;
  onToggleAdvanced: () => void;
}) {
  const themed = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const busy = data.busy !== null;
  const busyCategory = data.busy
    ? t(CLIENT_CACHE_CATEGORY_MESSAGES[data.busy])
    : null;
  const button = (
    label: string,
    onPress: () => void,
    disabled = false,
    accessibilityLabel = label,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[themed.button, disabled ? themed.disabled : null]}
    >
      <Text style={themed.label}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={themed.section} testID="settings-client-cache">
      <Text accessibilityRole="header" style={themed.title}>
        {t("settings:clientCache.title")}
      </Text>
      <Text style={themed.detail}>{t("settings:clientCache.description")}</Text>
      <Text style={themed.detail}>
        {t("settings:clientCache.budgetDescription")}
      </Text>
      <View style={themed.actions}>
        {button(
          data.status === "loading"
            ? t("common:status.loading")
            : t("common:actions.refresh"),
          onRefresh,
          busy || data.status === "loading",
        )}
        {button(
          t("settings:clientCache.clearAll"),
          () => onClear("all"),
          busy || data.rows.length === 0,
        )}
      </View>
      {busyCategory ? (
        <View accessibilityLiveRegion="polite" style={themed.busyStatus}>
          <ActivityIndicator size="small" color={colors.text.muted} />
          <Text style={themed.detail}>
            {t("common:status.loading")} · {busyCategory}
          </Text>
        </View>
      ) : null}
      {data.feedback ? (
        <Text accessibilityLiveRegion="polite" style={themed.detail}>
          {t(
            data.feedback === "cleared"
              ? "settings:clientCache.cleared"
              : "settings:clientCache.failure",
          )}
        </Text>
      ) : null}
      {data.status === "unavailable" ? (
        <Text accessibilityLiveRegion="polite" style={themed.detail}>
          {t("settings:clientCache.unavailable")}
        </Text>
      ) : null}
      {data.rows.map((row) => {
        const category = t(CLIENT_CACHE_CATEGORY_MESSAGES[row.category]);
        return (
          <View key={row.category} style={themed.row}>
            <View style={themed.rowContent}>
              <Text style={themed.label}>{category}</Text>
              <Text style={themed.detail}>
                {t("settings:clientCache.usage", {
                  used: row.usage
                    ? formatter.formatFileSize(row.usage.bytes)
                    : t("settings:clientCache.unknown"),
                  limit: formatter.formatFileSize(row.maxBytes),
                })}
              </Text>
            </View>
            {button(
              t("common:actions.clear"),
              () => onClear(row.category),
              busy,
              t("settings:clientCache.clearTitle", { category }),
            )}
          </View>
        );
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: advanced }}
        onPress={onToggleAdvanced}
        style={themed.button}
      >
        <Text style={themed.label}>{t("settings:clientCache.advanced")}</Text>
      </Pressable>
      {advanced ? (
        <View style={themed.diagnostics}>
          <Text style={themed.detail}>
            {t("settings:clientCache.diagnosticsDescription")}
          </Text>
          <Text style={themed.detail}>
            {t("settings:clientCache.diagnostics", {
              hits: formatter.formatNumber(data.metrics.hits),
              misses: formatter.formatNumber(data.metrics.misses),
              refreshes: formatter.formatNumber(data.metrics.refreshes),
              failures: formatter.formatNumber(data.metrics.failures),
              duration: formatter.formatNumber(data.metrics.averageReadMs, {
                maximumFractionDigits: 1,
              }),
            })}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
