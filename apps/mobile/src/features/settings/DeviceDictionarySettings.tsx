import React, { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { useI18n } from "@lumoralingo/i18n/react";
import { useDeviceDictionaryCatalog } from "@lumoralingo/shared/local-dictionaries/view-model";
import { dictionaryRequestId } from "@lumoralingo/shared/local-dictionaries/reader";
import {
  localDictionaryPort,
  isLocalDictionaryAvailable,
} from "../../../modules/local-dictionaries";
import { useMobileTheme } from "../../theme/mobileThemeContext";
const stateKeys = {
  ready: "dictionary:linked.states.ready",
  preparing: "dictionary:linked.states.preparing",
  missing: "dictionary:linked.states.missing",
  "permission-required": "dictionary:linked.states.permissionRequired",
  unsupported: "dictionary:linked.states.unsupported",
  error: "dictionary:linked.states.error",
} as const;
export function DeviceDictionarySettings() {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const dialogLifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    dialogLifetime.current = controller;
    return () => controller.abort();
  }, []);
  const model = useDeviceDictionaryCatalog(
    isLocalDictionaryAvailable() ? localDictionaryPort : undefined,
  );
  if (!isLocalDictionaryAvailable() || model.data.catalog?.supported === false)
    return null;
  const { catalog, busy, code } = model.data;
  const sources = [...(catalog?.sources ?? [])].sort(
    (a, b) => a.order - b.order,
  );
  const move = (id: string, delta: number) => {
    const ids = sources.map((source) => source.installationId);
    const from = ids.indexOf(id),
      to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    void model.actions.perform({ operation: "order", installationIds: ids });
  };
  const button = (label: string, onPress: () => void, disabled = busy) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        { borderColor: colors.border.default, opacity: disabled ? 0.5 : 1 },
      ]}
    >
      <Text style={{ color: colors.action.primaryBg }}>{label}</Text>
    </Pressable>
  );
  return (
    <View
      testID="device-dictionary-settings"
      style={[
        styles.panel,
        {
          backgroundColor: colors.surface.canvas,
          borderColor: colors.border.default,
        },
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: colors.text.primary }]}
      >
        {t("dictionary:linked.title")}
      </Text>
      <Text style={{ color: colors.text.secondary }}>
        {t("dictionary:linked.description")}
      </Text>
      <Text style={[styles.caption, { color: colors.text.muted }]}>
        {t("dictionary:linked.profileHint")}
      </Text>
      <Text style={[styles.caption, { color: colors.text.muted }]}>
        {t("dictionary:linked.experimental")}
      </Text>
      {button(
        t("dictionary:linked.link"),
        () =>
          void model.actions.perform({
            operation: "link",
            requestId: dictionaryRequestId(),
          }),
      )}
      {busy && (
        <View style={styles.row}>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: colors.text.secondary }}
          >
            {t("dictionary:status.preparing")}
          </Text>
          {button(t("common:actions.cancel"), model.actions.cancel, false)}
        </View>
      )}
      {code && code !== "cancelled" && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: colors.text.secondary }}
        >
          {t(
            code === "unsupported"
              ? "dictionary:linked.unsupportedProvider"
              : "dictionary:linked.error",
          )}
        </Text>
      )}
      {catalog?.operation?.partial && (
        <Text style={{ color: colors.text.secondary }}>
          {t("dictionary:linked.partial")}
        </Text>
      )}
      <Text style={{ color: colors.text.primary }}>
        {t("dictionary:linked.policy")}
      </Text>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{
            checked: catalog?.policy !== "selected-online",
            disabled: busy || !catalog,
          }}
          disabled={busy || !catalog}
          onPress={() =>
            void model.actions.perform({
              operation: "policy",
              policy: "local-only",
            })
          }
          style={styles.button}
        >
          <Text style={{ color: colors.action.primaryBg }}>
            {t("dictionary:linked.localOnly")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{
            checked: catalog?.policy === "selected-online",
            disabled: busy || !catalog,
          }}
          disabled={busy || !catalog}
          onPress={() =>
            void model.actions.perform({
              operation: "policy",
              policy: "selected-online",
            })
          }
          style={styles.button}
        >
          <Text style={{ color: colors.action.primaryBg }}>
            {t("dictionary:linked.selectedOnline")}
          </Text>
        </Pressable>
      </View>
      <Text style={[styles.caption, { color: colors.text.secondary }]}>
        {t(
          catalog?.policy === "selected-online"
            ? "dictionary:linked.onlineHint"
            : "dictionary:linked.localOnlyHint",
        )}
      </Text>
      {!catalog?.folders.length && (
        <Text style={{ color: colors.text.muted }}>
          {t("dictionary:linked.empty")}
        </Text>
      )}
      {catalog?.folders.map((folder) => (
        <View
          key={folder.folderId}
          style={[styles.folder, { borderColor: colors.border.default }]}
        >
          <Text style={[styles.title, { color: colors.text.primary }]}>
            {folder.label}
          </Text>
          <Text style={[styles.caption, { color: colors.text.muted }]}>
            {t(stateKeys[folder.status])}
          </Text>
          <View style={styles.row}>
            {button(
              t("common:actions.refresh"),
              () =>
                void model.actions.perform({
                  operation: "refresh",
                  folderId: folder.folderId,
                  requestId: dictionaryRequestId(),
                }),
            )}
            {button(
              t("dictionary:linked.reconnect"),
              () =>
                void model.actions.perform({
                  operation: "reconnect",
                  folderId: folder.folderId,
                  requestId: dictionaryRequestId(),
                }),
            )}
            {button(t("dictionary:linked.remove"), () => {
              const signal = dialogLifetime.current?.signal;
              void confirmNativeDialog({
                title: t("dictionary:linked.removeTitle"),
                message: t("dictionary:linked.removeConfirm", {
                  folder: folder.label,
                }),
                cancelLabel: t("common:actions.cancel"),
                confirmLabel: t("dictionary:linked.remove"),
                role: "destructive",
                signal,
              }).then((confirmed) => {
                if (confirmed && !signal?.aborted)
                  void model.actions.perform({
                    operation: "unlink",
                    folderId: folder.folderId,
                  });
              });
            })}
          </View>
          {sources
            .filter((source) => source.folderId === folder.folderId)
            .map((source) => (
              <View
                key={source.installationId}
                style={[
                  styles.source,
                  {
                    borderColor: colors.border.default,
                    backgroundColor: colors.surface.card,
                  },
                ]}
              >
                <View style={styles.row}>
                  <Text
                    style={[styles.sourceTitle, { color: colors.text.primary }]}
                  >
                    {source.title}
                  </Text>
                  <Switch
                    accessibilityLabel={source.title}
                    value={source.enabled}
                    disabled={busy}
                    onValueChange={(enabled) =>
                      void model.actions.perform({
                        operation: "enabled",
                        installationId: source.installationId,
                        enabled,
                      })
                    }
                  />
                </View>
                <Text style={{ color: colors.text.secondary }}>
                  {t(stateKeys[source.status])}
                </Text>
                <Text style={[styles.caption, { color: colors.text.muted }]}>
                  {t("dictionary:linked.sizes", {
                    content: formatter.formatNumber(
                      Number(source.contentBytes),
                    ),
                    index: formatter.formatNumber(Number(source.indexBytes)),
                  })}
                </Text>
                {source.warnings.length > 0 && (
                  <Text
                    style={[styles.caption, { color: colors.text.secondary }]}
                  >
                    {t("dictionary:linked.compatibility")}
                  </Text>
                )}
                <View style={styles.row}>
                  {button(
                    t("dictionary:linked.priorityUp"),
                    () => move(source.installationId, -1),
                    busy ||
                      sources[0]?.installationId === source.installationId,
                  )}
                  {button(
                    t("dictionary:linked.priorityDown"),
                    () => move(source.installationId, 1),
                    busy ||
                      sources.at(-1)?.installationId === source.installationId,
                  )}
                  {button(
                    t("dictionary:linked.rebuild"),
                    () =>
                      void model.actions.perform({
                        operation: "rebuild",
                        installationId: source.installationId,
                        requestId: dictionaryRequestId(),
                      }),
                    busy || !source.enabled,
                  )}
                </View>
                <View style={styles.row}>
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: source.themeMode === "app",
                      disabled: busy,
                    }}
                    disabled={busy}
                    onPress={() =>
                      void model.actions.perform({
                        operation: "theme",
                        installationId: source.installationId,
                        themeMode: "app",
                      })
                    }
                    style={styles.button}
                  >
                    <Text style={{ color: colors.action.primaryBg }}>
                      {t("dictionary:linked.appTheme")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: source.themeMode === "dictionary",
                      disabled: busy,
                    }}
                    disabled={busy}
                    onPress={() =>
                      void model.actions.perform({
                        operation: "theme",
                        installationId: source.installationId,
                        themeMode: "dictionary",
                      })
                    }
                    style={styles.button}
                  >
                    <Text style={{ color: colors.action.primaryBg }}>
                      {t("dictionary:linked.preserveColors")}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ))}
        </View>
      ))}
    </View>
  );
}
const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 12, padding: 16, gap: 12 },
  title: { fontSize: 16, fontWeight: "600" },
  caption: { fontSize: 12, lineHeight: 18 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  button: { minHeight: 44, padding: 10, borderWidth: 1, borderRadius: 6 },
  folder: { borderTopWidth: 1, paddingTop: 12, gap: 8 },
  source: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 8 },
  sourceTitle: { flex: 1, minWidth: 0 },
});
