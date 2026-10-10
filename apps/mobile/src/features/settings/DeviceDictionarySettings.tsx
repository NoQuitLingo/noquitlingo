import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import { StyledPressable } from "../../components/ui/StyledPressable";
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
  const [advanced, setAdvanced] = useState(false);
  const [expanded, setExpanded] = useState<string>();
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
  const refresh = (folderId: string) =>
    void model.actions.perform({
      operation: "refresh",
      folderId,
      requestId: dictionaryRequestId(),
    });
  const reconnect = (folderId: string) =>
    void model.actions.perform({
      operation: "reconnect",
      folderId,
      requestId: dictionaryRequestId(),
    });
  const move = (id: string, delta: number) => {
    const ids = sources.map((source) => source.installationId);
    const from = ids.indexOf(id),
      to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    void model.actions.perform({ operation: "order", installationIds: ids });
  };
  const button = (
    label: string,
    onPress: () => void,
    disabled = busy,
    primary = false,
  ) => (
    <StyledPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          opacity: disabled ? 0.5 : 1,
          backgroundColor: primary
            ? pressed && !disabled
              ? colors.action.primaryBgPressed
              : colors.action.primaryBg
            : pressed && !disabled
              ? colors.action.ghostBgHover
              : colors.action.ghostBg,
        },
      ]}
    >
      <Text
        style={[
          styles.buttonLabel,
          { color: primary ? colors.action.primaryFg : colors.text.primary },
        ]}
      >
        {label}
      </Text>
    </StyledPressable>
  );
  const options = (id: string, name: string) => (
    <StyledPressable
      accessibilityRole="button"
      accessibilityLabel={t("dictionary:linked.optionsFor", { name })}
      accessibilityState={{ expanded: expanded === id }}
      onPress={() => setExpanded(expanded === id ? undefined : id)}
      style={({ pressed }) => [
        styles.options,
        {
          backgroundColor: pressed
            ? colors.action.ghostBgHover
            : colors.action.ghostBg,
        },
      ]}
    >
      <Text style={[styles.optionsLabel, { color: colors.text.secondary }]}>
        ⋯
      </Text>
    </StyledPressable>
  );
  return (
    <View
      testID="device-dictionary-settings"
      style={[
        styles.panel,
        {
          backgroundColor: colors.surface.card,
          borderColor: colors.border.default,
        },
      ]}
    >
      <View style={styles.row}>
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: colors.text.primary }]}
        >
          {t("dictionary:linked.title")}
        </Text>
        <Text style={[styles.caption, { color: colors.text.muted }]}>
          {t(
            catalog?.policy === "selected-online"
              ? "dictionary:linked.selectedOnline"
              : "dictionary:linked.localOnly",
          )}
        </Text>
      </View>
      <Text style={[styles.description, { color: colors.text.secondary }]}>
        {t("dictionary:linked.description")}
      </Text>
      {button(
        t("dictionary:linked.link"),
        () =>
          void model.actions.perform({
            operation: "link",
            requestId: dictionaryRequestId(),
          }),
        busy,
        true,
      )}
      {busy && (
        <View style={styles.row}>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: colors.text.muted }}
          >
            {t("dictionary:linked.states.preparing")}
          </Text>
          {button(t("common:actions.cancel"), model.actions.cancel, false)}
        </View>
      )}
      {code && code !== "cancelled" && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: colors.status.error }}
        >
          {t(
            code === "unsupported"
              ? "dictionary:linked.unsupportedProvider"
              : "dictionary:linked.error",
          )}
        </Text>
      )}
      {catalog?.operation?.partial && (
        <Text style={[styles.caption, { color: colors.text.secondary }]}>
          {t("dictionary:linked.partial")}
        </Text>
      )}
      {!catalog?.folders.length && (
        <Text
          style={[
            styles.empty,
            {
              color: colors.text.muted,
              backgroundColor: colors.surface.subtle,
            },
          ]}
        >
          {t("dictionary:linked.empty")}
        </Text>
      )}
      {catalog?.folders.map((folder) => (
        <View key={folder.folderId} style={styles.folder}>
          <View style={styles.row}>
            <View style={styles.sourceTitle}>
              <Text
                style={[styles.folderTitle, { color: colors.text.secondary }]}
              >
                {folder.label}
              </Text>
              {folder.status !== "ready" && (
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.caption, { color: colors.status.warning }]}
                >
                  {t(stateKeys[folder.status])}
                </Text>
              )}
            </View>
            {options(folder.folderId, folder.label)}
          </View>
          {folder.status !== "ready" &&
            button(t("dictionary:linked.reconnect"), () =>
              reconnect(folder.folderId),
            )}
          {expanded === folder.folderId && (
            <View
              style={[
                styles.details,
                { backgroundColor: colors.surface.subtle },
              ]}
            >
              {button(t("common:actions.refresh"), () =>
                refresh(folder.folderId),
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
          )}
          <View
            style={[styles.sourceList, { borderColor: colors.border.default }]}
          >
            {!sources.some((source) => source.folderId === folder.folderId) && (
              <Text
                style={[
                  styles.source,
                  styles.description,
                  { color: colors.text.muted },
                ]}
              >
                {t("dictionary:linked.noDictionaries")}
              </Text>
            )}
            {sources
              .filter((source) => source.folderId === folder.folderId)
              .map((source, index) => (
                <View
                  key={source.installationId}
                  style={[
                    styles.source,
                    index > 0 && {
                      borderTopWidth: 1,
                      borderTopColor: colors.border.default,
                    },
                  ]}
                >
                  <View style={styles.row}>
                    <View style={styles.sourceTitle}>
                      <Text
                        style={[
                          styles.sourceName,
                          { color: colors.text.primary },
                        ]}
                      >
                        {source.title}
                      </Text>
                      <Text
                        accessibilityLiveRegion={
                          source.status === "preparing" ? "polite" : undefined
                        }
                        style={[styles.caption, { color: colors.text.muted }]}
                      >
                        {t(
                          !source.enabled && source.status === "ready"
                            ? "dictionary:linked.off"
                            : stateKeys[source.status],
                        )}
                      </Text>
                    </View>
                    <Switch
                      accessibilityLabel={source.title}
                      trackColor={{
                        false: colors.border.default,
                        true: colors.text.primary,
                      }}
                      thumbColor={
                        source.enabled
                          ? colors.text.inverse
                          : colors.surface.raised
                      }
                      ios_backgroundColor={colors.border.default}
                      value={source.enabled}
                      disabled={
                        busy ||
                        (!source.enabled && source.status === "unsupported")
                      }
                      onValueChange={(enabled) =>
                        void model.actions.perform({
                          operation: "enabled",
                          installationId: source.installationId,
                          enabled,
                        })
                      }
                    />
                    {options(source.installationId, source.title)}
                  </View>
                  {source.enabled &&
                    source.status === "error" &&
                    button(
                      t("common:actions.retry"),
                      () =>
                        void model.actions.perform({
                          operation: "rebuild",
                          installationId: source.installationId,
                          requestId: dictionaryRequestId(),
                        }),
                    )}
                  {source.status === "missing" &&
                    folder.status === "ready" &&
                    button(t("common:actions.refresh"), () =>
                      refresh(folder.folderId),
                    )}
                  {expanded === source.installationId && (
                    <View
                      style={[
                        styles.details,
                        { backgroundColor: colors.surface.subtle },
                      ]}
                    >
                      <Text
                        style={[styles.caption, { color: colors.text.muted }]}
                      >
                        {t("dictionary:linked.sizes", {
                          content: formatter.formatNumber(
                            Number(source.contentBytes),
                          ),
                          index: formatter.formatNumber(
                            Number(source.indexBytes),
                          ),
                        })}
                      </Text>
                      {source.warnings.length > 0 && (
                        <Text
                          style={[
                            styles.caption,
                            { color: colors.text.secondary },
                          ]}
                        >
                          {t("dictionary:linked.compatibility")}
                        </Text>
                      )}
                      <View style={styles.row}>
                        {["app", "dictionary"].map((mode) => (
                          <StyledPressable
                            key={mode}
                            accessibilityRole="radio"
                            accessibilityState={{
                              checked: source.themeMode === mode,
                              disabled: busy,
                            }}
                            disabled={busy}
                            onPress={() =>
                              void model.actions.perform({
                                operation: "theme",
                                installationId: source.installationId,
                                themeMode:
                                  mode === "dictionary" ? "dictionary" : "app",
                              })
                            }
                            style={({ pressed }) => [
                              styles.button,
                              {
                                opacity: busy ? 0.5 : 1,
                                backgroundColor:
                                  pressed && !busy
                                    ? colors.action.secondaryBgHover
                                    : source.themeMode === mode
                                      ? colors.action.secondaryBg
                                      : colors.action.ghostBg,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.buttonLabel,
                                { color: colors.text.primary },
                              ]}
                            >
                              {t(
                                mode === "app"
                                  ? "dictionary:linked.appTheme"
                                  : "dictionary:linked.preserveColors",
                              )}
                            </Text>
                          </StyledPressable>
                        ))}
                      </View>
                      {sources.length > 1 && (
                        <View style={styles.row}>
                          {button(
                            t("dictionary:linked.priorityUp"),
                            () => move(source.installationId, -1),
                            busy ||
                              sources[0]?.installationId ===
                                source.installationId,
                          )}
                          {button(
                            t("dictionary:linked.priorityDown"),
                            () => move(source.installationId, 1),
                            busy ||
                              sources.at(-1)?.installationId ===
                                source.installationId,
                          )}
                        </View>
                      )}
                    </View>
                  )}
                </View>
              ))}
          </View>
        </View>
      ))}
      <View style={[styles.advanced, { borderColor: colors.border.default }]}>
        <StyledPressable
          accessibilityRole="button"
          accessibilityState={{ expanded: advanced }}
          onPress={() => setAdvanced(!advanced)}
          style={styles.advancedButton}
        >
          <Text style={[styles.buttonLabel, { color: colors.text.secondary }]}>
            {t("dictionary:linked.advanced")}
          </Text>
          <Text style={{ color: colors.text.muted }}>
            {advanced ? "−" : "+"}
          </Text>
        </StyledPressable>
        {advanced && (
          <View style={styles.details}>
            <Text style={[styles.folderTitle, { color: colors.text.primary }]}>
              {t("dictionary:linked.policy")}
            </Text>
            <View style={styles.row}>
              {["local-only", "selected-online"].map((policy) => (
                <StyledPressable
                  key={policy}
                  accessibilityRole="radio"
                  accessibilityState={{
                    checked: catalog?.policy === policy,
                    disabled: busy || !catalog,
                  }}
                  disabled={busy || !catalog}
                  onPress={() =>
                    void model.actions.perform({
                      operation: "policy",
                      policy:
                        policy === "selected-online"
                          ? "selected-online"
                          : "local-only",
                    })
                  }
                  style={({ pressed }) => [
                    styles.button,
                    {
                      backgroundColor:
                        pressed && !busy
                          ? colors.action.secondaryBgHover
                          : catalog?.policy === policy
                            ? colors.action.secondaryBg
                            : colors.action.ghostBg,
                    },
                  ]}
                >
                  <Text
                    style={[styles.buttonLabel, { color: colors.text.primary }]}
                  >
                    {t(
                      policy === "selected-online"
                        ? "dictionary:linked.selectedOnline"
                        : "dictionary:linked.localOnly",
                    )}
                  </Text>
                </StyledPressable>
              ))}
            </View>
            <Text style={[styles.caption, { color: colors.text.secondary }]}>
              {t(
                catalog?.policy === "selected-online"
                  ? "dictionary:linked.onlineHint"
                  : "dictionary:linked.localOnlyHint",
              )}
            </Text>
            <Text style={[styles.caption, { color: colors.text.muted }]}>
              {t("dictionary:linked.profileHint")}
            </Text>
            <Text style={[styles.caption, { color: colors.text.muted }]}>
              {t("dictionary:linked.experimental")}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 },
  title: { fontSize: 16, fontWeight: "600", flex: 1 },
  description: { fontSize: 14, lineHeight: 21 },
  caption: { fontSize: 12, lineHeight: 18, marginTop: 2 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  button: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLabel: { fontSize: 14, fontWeight: "500" },
  empty: { padding: 14, borderRadius: 10, fontSize: 14 },
  folder: { gap: 8 },
  folderTitle: { fontSize: 13, fontWeight: "500" },
  sourceList: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  source: { padding: 12, gap: 8 },
  sourceTitle: { flex: 1, minWidth: 0 },
  sourceName: { fontSize: 14, fontWeight: "500" },
  options: {
    minHeight: 44,
    width: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  optionsLabel: { fontSize: 24, lineHeight: 28 },
  details: { padding: 10, borderRadius: 8, gap: 8 },
  advanced: { borderTopWidth: 1, paddingTop: 4 },
  advancedButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
});
