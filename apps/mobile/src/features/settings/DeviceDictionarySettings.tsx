import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  Check,
  FolderPlus,
  GripVertical,
  HardDrive,
  MoreHorizontal,
  X,
} from "lucide-react-native";
import Sortable, {
  type SortableGridDragEndCallback,
  type SortableGridRenderItem,
} from "react-native-sortables";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { useI18n } from "@lumoralingo/i18n/react";
import { authService } from "@lumoralingo/api";
import {
  useDeviceDictionaryCatalog,
  type OnlineDictionarySelectionControls,
} from "@lumoralingo/shared/local-dictionaries/view-model";
import { dictionaryRequestId } from "@lumoralingo/shared/local-dictionaries/reader";
import type { DeviceSource } from "@lumoralingo/shared/local-dictionaries";
import {
  localDictionaryPort,
  isLocalDictionaryAvailable,
} from "../../../modules/local-dictionaries";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { DictionaryResourceAssignments } from "./DictionaryResourceAssignments";
const stateKeys = {
  ready: "dictionary:linked.states.ready",
  preparing: "dictionary:linked.states.preparing",
  missing: "dictionary:linked.states.missing",
  "permission-required": "dictionary:linked.states.permissionRequired",
  unsupported: "dictionary:linked.states.unsupported",
  error: "dictionary:linked.states.error",
} as const;
type Selection =
  { kind: "folder" | "source"; id: string } | { kind: "folders" };

/** Keep event-only consent actions behind a React child boundary. */
function OnlineDictionaryContent({
  renderSources,
  controls,
}: {
  renderSources: (
    controls: OnlineDictionarySelectionControls,
  ) => React.ReactNode;
  controls: OnlineDictionarySelectionControls;
}) {
  return renderSources(controls);
}

/** One management surface; online choices retain their own account-owned model. */
export function DeviceDictionarySettings({
  onDragActiveChange,
  onlineSources,
}: {
  onDragActiveChange?: (active: boolean) => void;
  onlineSources?: {
    hasSources: boolean;
    content: (controls: OnlineDictionarySelectionControls) => React.ReactNode;
  };
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const [selection, setSelection] = useState<Selection>();
  const [onlinePending, setOnlinePending] = useState(false);
  const onlinePendingRef = useRef(false);
  const dialogLifetime = useRef<AbortController | undefined>(undefined);
  const droppedOrder = useRef<string[] | undefined>(undefined);
  const releaseFrame = useRef<number | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    dialogLifetime.current = controller;
    return () => {
      controller.abort();
      if (releaseFrame.current !== undefined)
        cancelAnimationFrame(releaseFrame.current);
    };
  }, []);
  const model = useDeviceDictionaryCatalog(
    isLocalDictionaryAvailable() ? localDictionaryPort : undefined,
  );
  const { catalog, busy, code } = model.data;
  const { perform } = model.actions;
  const sources = useMemo(
    () => [...(catalog?.sources ?? [])].sort((a, b) => a.order - b.order),
    [catalog?.sources],
  );
  const selectedSource =
    selection?.kind === "source"
      ? sources.find((source) => source.installationId === selection.id)
      : undefined;
  const selectedFolder =
    selection?.kind === "folder"
      ? catalog?.folders.find((folder) => folder.folderId === selection.id)
      : undefined;
  const optionsTitle =
    selectedSource?.title ??
    selectedFolder?.label ??
    (selection?.kind === "folders"
      ? t("dictionary:linked.folders")
      : undefined);
  const refresh = (folderId: string) =>
    void perform({
      operation: "refresh",
      folderId,
      requestId: dictionaryRequestId(),
    });
  const move = useCallback(
    (id: string, delta: number) => {
      const ids = sources.map((source) => source.installationId);
      const from = ids.indexOf(id),
        to = from + delta;
      if (from < 0 || to < 0 || to >= ids.length) return;
      [ids[from], ids[to]] = [ids[to], ids[from]];
      void perform({ operation: "order", installationIds: ids });
    },
    [sources, perform],
  );
  const handleDragEnd = useCallback<SortableGridDragEndCallback<DeviceSource>>(
    ({ data, fromIndex, toIndex }) => {
      if (fromIndex !== toIndex)
        droppedOrder.current = data.map((source) => source.installationId);
    },
    [],
  );
  const finishDrag = useCallback(() => {
    onDragActiveChange?.(false);
    // Publish the reordered data only after Sortable has released its native
    // transforms, matching the online dictionary list's drop-settling contract.
    releaseFrame.current = requestAnimationFrame(() => {
      releaseFrame.current = requestAnimationFrame(() => {
        releaseFrame.current = undefined;
        const ids = droppedOrder.current;
        droppedOrder.current = undefined;
        if (ids) void perform({ operation: "order", installationIds: ids });
      });
    });
  }, [onDragActiveChange, perform]);
  const button = (label: string, onPress: () => void, primary = false) => (
    <StyledPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: primary
            ? pressed && !busy
              ? colors.action.primaryBgPressed
              : colors.action.primaryBg
            : pressed && !busy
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
  const options = (kind: "folder" | "source", id: string, name: string) => (
    <StyledPressable
      accessibilityRole="button"
      accessibilityLabel={t("dictionary:linked.optionsFor", { name })}
      onPress={() => setSelection({ kind, id })}
      style={({ pressed }) => [
        styles.iconButton,
        {
          backgroundColor: pressed
            ? colors.action.ghostBgHover
            : colors.action.ghostBg,
        },
      ]}
    >
      <MoreHorizontal size={18} color={colors.text.secondary} />
    </StyledPressable>
  );
  const renderSource: SortableGridRenderItem<DeviceSource> = ({
    item: source,
    index,
  }) => {
    const canReorder = !busy && sources.length > 1;
    const handle = (
      <Pressable
        accessibilityRole="adjustable"
        accessibilityLabel={t("settings:dictionaries.source.reorder", {
          name: source.title,
        })}
        accessibilityState={{ disabled: !canReorder }}
        accessibilityActions={[
          {
            name: "decrement",
            label: t("settings:dictionaries.source.moveUp"),
          },
          {
            name: "increment",
            label: t("settings:dictionaries.source.moveDown"),
          },
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (canReorder && nativeEvent.actionName === "decrement")
            move(source.installationId, -1);
          if (canReorder && nativeEvent.actionName === "increment")
            move(source.installationId, 1);
        }}
        disabled={!canReorder}
        delayLongPress={120}
        style={styles.dragHandle}
      >
        <GripVertical
          size={18}
          color={canReorder ? colors.text.secondary : colors.text.muted}
        />
      </Pressable>
    );
    const disabled =
      busy || (!source.enabled && source.status === "unsupported");
    return (
      <View
        style={[
          styles.source,
          { backgroundColor: colors.surface.canvas },
          index > 0 && {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.border.subtle,
          },
        ]}
      >
        <View style={styles.row}>
          {canReorder ? <Sortable.Handle>{handle}</Sortable.Handle> : handle}
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={source.title}
            accessibilityHint={t("dictionary:linked.title")}
            accessibilityState={{ checked: source.enabled, disabled }}
            disabled={disabled}
            onPress={() =>
              void perform({
                operation: "enabled",
                installationId: source.installationId,
                enabled: !source.enabled,
              })
            }
            style={[styles.sourceToggle, styles.row]}
          >
            <View style={styles.sourceTitle}>
              <View style={[styles.row, styles.sourceHeading]}>
                <View style={styles.originIcon}>
                  <HardDrive
                    accessible={false}
                    size={14}
                    color={colors.text.muted}
                  />
                </View>
                <Text
                  style={[
                    styles.sourceName,
                    styles.sourceTitle,
                    { color: colors.text.primary },
                  ]}
                >
                  {source.title}
                </Text>
              </View>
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
              {source.resourcesConfigured === false && (
                <Text
                  style={[styles.caption, { color: colors.text.secondary }]}
                >
                  {t("dictionary:linked.resources.required")}
                </Text>
              )}
              {(catalog?.folders.length ?? 0) > 1 && (
                <Text style={[styles.caption, { color: colors.text.muted }]}>
                  {
                    catalog?.folders.find(
                      (folder) => folder.folderId === source.folderId,
                    )?.label
                  }
                </Text>
              )}
            </View>
            <View
              style={[
                styles.checkbox,
                {
                  borderColor: source.enabled
                    ? colors.text.primary
                    : colors.border.subtle,
                  backgroundColor: source.enabled
                    ? colors.text.primary
                    : colors.surface.canvas,
                },
              ]}
            >
              {source.enabled && (
                <Check size={14} color={colors.text.inverse} />
              )}
            </View>
          </Pressable>
          {options("source", source.installationId, source.title)}
        </View>
        {source.enabled &&
          source.status === "error" &&
          button(
            t("common:actions.retry"),
            () =>
              void perform({
                operation: "rebuild",
                installationId: source.installationId,
                requestId: dictionaryRequestId(),
              }),
          )}
        {source.status === "missing" &&
          catalog?.folders.find((folder) => folder.folderId === source.folderId)
            ?.status === "ready" &&
          button(t("common:actions.refresh"), () => refresh(source.folderId))}
      </View>
    );
  };
  const deviceAvailable =
    isLocalDictionaryAvailable() && catalog?.supported !== false;
  const onlineAllowed = model.data.lookupPolicy === "selected-online";
  const enableOnline = useCallback<OnlineDictionarySelectionControls["enable"]>(
    async (saveSelection) => {
      if (onlinePendingRef.current || (deviceAvailable && (!catalog || busy)))
        return false;
      const signal = dialogLifetime.current?.signal;
      const currentAccount = authService.captureRuntimeGuard();
      onlinePendingRef.current = true;
      setOnlinePending(true);
      try {
        if (
          deviceAvailable &&
          !onlineAllowed &&
          !(await confirmNativeDialog({
            title: t("dictionary:linked.allowOnline"),
            message: t("dictionary:linked.onlineHint"),
            cancelLabel: t("common:actions.cancel"),
            confirmLabel: t("common:actions.confirm"),
            signal,
          }))
        )
          return false;
        if (signal?.aborted || !currentAccount()) return false;
        // Save only the checked source before allowing automatic online work.
        await saveSelection();
        if (signal?.aborted || !currentAccount()) return false;
        return !deviceAvailable || onlineAllowed
          ? true
          : await perform({ operation: "policy", policy: "selected-online" });
      } finally {
        onlinePendingRef.current = false;
        if (!signal?.aborted) setOnlinePending(false);
      }
    },
    [busy, catalog, deviceAvailable, onlineAllowed, perform, t],
  );
  const disableOnline = useCallback(
    () =>
      deviceAvailable
        ? perform({ operation: "policy", policy: "local-only" })
        : Promise.resolve(true),
    [deviceAvailable, perform],
  );
  const onlineControls: OnlineDictionarySelectionControls = {
    allowed: onlineAllowed,
    ready: !deviceAvailable || Boolean(catalog && !busy && !onlinePending),
    enable: enableOnline,
    disable: disableOnline,
  };
  const hasSources = sources.length > 0 || Boolean(onlineSources?.hasSources);
  if (!deviceAvailable && !onlineSources) return null;
  return (
    <>
      <View testID="device-dictionary-settings" style={styles.panel}>
        <View testID="dictionary-settings-toolbar" style={styles.row}>
          <Text
            accessibilityRole="header"
            style={[
              styles.title,
              styles.sourceTitle,
              { color: colors.text.primary },
            ]}
          >
            {t("settings:dictionaries.title")}
          </Text>
          {deviceAvailable && (
            <StyledPressable
              accessibilityRole="button"
              accessibilityLabel={t("dictionary:linked.link")}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() =>
                void perform({
                  operation: "link",
                  requestId: dictionaryRequestId(),
                })
              }
              style={({ pressed }) => [
                styles.button,
                styles.row,
                {
                  backgroundColor: pressed
                    ? colors.action.primaryBgPressed
                    : colors.action.primaryBg,
                },
              ]}
            >
              <FolderPlus size={18} color={colors.action.primaryFg} />
              <Text
                style={[styles.buttonLabel, { color: colors.action.primaryFg }]}
              >
                {t("common:actions.add")}
              </Text>
            </StyledPressable>
          )}
          {Boolean(catalog?.folders.length) && (
            <StyledPressable
              accessibilityRole="button"
              accessibilityLabel={t("dictionary:linked.folders")}
              onPress={() => setSelection({ kind: "folders" })}
              style={styles.iconButton}
            >
              <MoreHorizontal size={18} color={colors.text.secondary} />
            </StyledPressable>
          )}
        </View>
        {busy && (
          <View testID="dictionary-operation-progress" style={styles.row}>
            <Text
              accessibilityLiveRegion="polite"
              style={{ color: colors.text.muted }}
            >
              {t("dictionary:linked.states.preparing")}
            </Text>
            <StyledPressable
              accessibilityRole="button"
              onPress={model.actions.cancel}
              style={styles.button}
            >
              <Text style={{ color: colors.text.primary }}>
                {t("common:actions.cancel")}
              </Text>
            </StyledPressable>
          </View>
        )}
        {code && code !== "cancelled" && (
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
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
        {!hasSources && (
          <Text style={[styles.caption, { color: colors.text.muted }]}>
            {t(
              deviceAvailable
                ? "dictionary:linked.description"
                : "dictionary:unavailable.description",
            )}
          </Text>
        )}
        {catalog?.folders
          .filter((folder) => folder.status !== "ready")
          .map((folder) => (
            <View key={folder.folderId} style={styles.row}>
              <View style={styles.sourceTitle}>
                <Text
                  style={[styles.folderTitle, { color: colors.text.secondary }]}
                >
                  {folder.label}
                </Text>
                {folder.status !== "ready" && (
                  <Text
                    style={[styles.caption, { color: colors.status.warning }]}
                  >
                    {t(stateKeys[folder.status])}
                  </Text>
                )}
              </View>
              {folder.status !== "ready" &&
                button(
                  t("dictionary:linked.reconnect"),
                  () =>
                    void perform({
                      operation: "reconnect",
                      folderId: folder.folderId,
                      requestId: dictionaryRequestId(),
                    }),
                )}
              {options("folder", folder.folderId, folder.label)}
            </View>
          ))}
        {catalog?.folders.length && !sources.length ? (
          <Text style={[styles.caption, { color: colors.text.muted }]}>
            {t("dictionary:linked.noDictionaries")}
          </Text>
        ) : null}
        {(sources.length > 0 || onlineSources) && (
          <View
            testID="dictionary-source-list"
            style={[
              styles.sourceList,
              {
                borderColor: colors.border.subtle,
                borderWidth: hasSources ? 1 : 0,
              },
            ]}
          >
            {sources.length > 0 && (
              <Sortable.Grid
                data={sources}
                columns={1}
                customHandle
                keyExtractor={(source) => source.installationId}
                renderItem={renderSource}
                onDragStart={() => {
                  droppedOrder.current = undefined;
                  onDragActiveChange?.(true);
                }}
                onDragEnd={handleDragEnd}
                onActiveItemDropped={finishDrag}
                dimensionsAnimationType="none"
                activeItemOpacity={1}
                activeItemScale={1}
                activeItemShadowOpacity={0}
                inactiveItemOpacity={1}
                inactiveItemScale={1}
                autoScrollEnabled={false}
                dragActivationDelay={120}
                overDrag="vertical"
                rowGap={0}
                strategy="insert"
              />
            )}
            {onlineSources && (
              <View
                style={
                  sources.length > 0 && onlineSources.hasSources
                    ? {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border.subtle,
                      }
                    : undefined
                }
              >
                <OnlineDictionaryContent
                  renderSources={onlineSources.content}
                  controls={onlineControls}
                />
              </View>
            )}
          </View>
        )}
      </View>
      {optionsTitle && (
        <NativeBottomSheet
          visible
          onDismiss={() => setSelection(undefined)}
          testID="dictionary-options-sheet"
          maxDynamicHeightRatio={0.75}
        >
          <View accessibilityViewIsModal>
            <View style={[styles.sheetHeader, styles.row]}>
              <Text
                accessibilityRole="header"
                style={[
                  styles.title,
                  styles.sourceTitle,
                  { color: colors.text.primary },
                ]}
              >
                {optionsTitle}
              </Text>
              <StyledPressable
                accessibilityRole="button"
                accessibilityLabel={t("common:actions.close")}
                onPress={() => setSelection(undefined)}
                style={styles.iconButton}
              >
                <X size={20} color={colors.text.secondary} />
              </StyledPressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetContent}>
              {selection?.kind === "folders" &&
                catalog?.folders.map((folder) => (
                  <View key={folder.folderId} style={styles.row}>
                    <Text
                      style={[
                        styles.sourceTitle,
                        styles.sourceName,
                        { color: colors.text.primary },
                      ]}
                    >
                      {folder.label}
                    </Text>
                    {options("folder", folder.folderId, folder.label)}
                  </View>
                ))}
              {selectedSource && (
                <>
                  <Text
                    style={[styles.sourceName, { color: colors.text.primary }]}
                  >
                    {t("dictionary:linked.appearance")}
                  </Text>
                  <Text style={[styles.caption, { color: colors.text.muted }]}>
                    {t("dictionary:linked.appearanceHint")}
                  </Text>
                  {(["app", "dictionary"] as const).map((mode) => (
                    <Pressable
                      key={mode}
                      accessibilityRole="radio"
                      accessibilityLabel={t(
                        mode === "app"
                          ? "dictionary:linked.appTheme"
                          : "dictionary:linked.preserveColors",
                      )}
                      accessibilityState={{
                        checked: selectedSource.themeMode === mode,
                        disabled: busy,
                      }}
                      disabled={busy}
                      onPress={() => {
                        if (selectedSource.themeMode !== mode)
                          void perform({
                            operation: "theme",
                            installationId: selectedSource.installationId,
                            themeMode: mode,
                          });
                      }}
                      style={[
                        styles.themeOption,
                        styles.row,
                        {
                          backgroundColor:
                            selectedSource.themeMode === mode
                              ? colors.surface.subtle
                              : colors.surface.card,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.sourceTitle,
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
                      <View
                        style={[
                          styles.checkbox,
                          styles.radio,
                          { borderColor: colors.border.default },
                        ]}
                      >
                        {selectedSource.themeMode === mode && (
                          <Check size={14} color={colors.text.primary} />
                        )}
                      </View>
                    </Pressable>
                  ))}
                  <DictionaryResourceAssignments
                    port={localDictionaryPort}
                    installationId={selectedSource.installationId}
                  />
                  <Text style={[styles.caption, { color: colors.text.muted }]}>
                    {t("dictionary:linked.sizes", {
                      content: formatter.formatNumber(
                        Number(selectedSource.contentBytes),
                      ),
                      index: formatter.formatNumber(
                        Number(selectedSource.indexBytes),
                      ),
                    })}
                  </Text>
                  {selectedSource.warnings.length > 0 && (
                    <Text
                      style={[styles.caption, { color: colors.text.secondary }]}
                    >
                      {t("dictionary:linked.compatibility")}
                    </Text>
                  )}
                </>
              )}
              {selectedFolder && (
                <>
                  {button(t("common:actions.refresh"), () => {
                    setSelection(undefined);
                    refresh(selectedFolder.folderId);
                  })}
                  {button(t("dictionary:linked.remove"), () => {
                    const signal = dialogLifetime.current?.signal;
                    void confirmNativeDialog({
                      title: t("dictionary:linked.removeTitle"),
                      message: t("dictionary:linked.removeConfirm", {
                        folder: selectedFolder.label,
                      }),
                      cancelLabel: t("common:actions.cancel"),
                      confirmLabel: t("dictionary:linked.remove"),
                      role: "destructive",
                      signal,
                    }).then((confirmed) => {
                      if (confirmed && !signal?.aborted) {
                        setSelection(undefined);
                        void perform({
                          operation: "unlink",
                          folderId: selectedFolder.folderId,
                        });
                      }
                    });
                  })}
                </>
              )}
              {code && code !== "cancelled" && (
                <Text
                  accessibilityRole="alert"
                  style={{ color: colors.status.error }}
                >
                  {t("dictionary:linked.error")}
                </Text>
              )}
            </ScrollView>
          </View>
        </NativeBottomSheet>
      )}
    </>
  );
}
const styles = StyleSheet.create({
  panel: { padding: 16, gap: 12 },
  title: { fontSize: 16, fontWeight: "600" },
  caption: { fontSize: 12, lineHeight: 18, marginTop: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  button: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLabel: { fontSize: 14, fontWeight: "500" },
  sourceHeading: { alignItems: "flex-start" },
  originIcon: { height: 20, alignItems: "center", justifyContent: "center" },
  folderTitle: { fontSize: 13, fontWeight: "500" },
  sourceList: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  source: { padding: 12, gap: 8 },
  sourceToggle: { flex: 1, minHeight: 44 },
  sourceTitle: { flex: 1, minWidth: 0 },
  sourceName: {
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 20,
    includeFontPadding: false,
  },
  iconButton: {
    height: 44,
    width: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  dragHandle: {
    height: 44,
    width: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  checkbox: {
    width: 24,
    height: 24,
    borderWidth: 1,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  radio: { borderRadius: 12 },
  sheetHeader: { paddingHorizontal: 20, paddingTop: 8 },
  sheetContent: { padding: 20, gap: 12 },
  themeOption: { minHeight: 48, padding: 12, borderRadius: 10 },
});
