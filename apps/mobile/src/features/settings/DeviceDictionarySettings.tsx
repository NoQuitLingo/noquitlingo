import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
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
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { message } from "@noquitlingo/i18n";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { NativeDialogHost } from "../../components/ui/NativeDialogHost";
import { useI18n } from "@noquitlingo/i18n/react";
import { useDeviceDictionaryCatalog } from "@noquitlingo/shared/local-dictionaries/view-model";
import { dictionaryRequestId } from "@noquitlingo/shared/local-dictionaries/reader";
import type { DeviceSource } from "@noquitlingo/shared/local-dictionaries";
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

function OnlineDictionaryContent({
  renderSources,
}: {
  renderSources: () => React.ReactNode;
}) {
  return renderSources();
}

/** One management surface; online choices retain their own account-owned model. */
export function DeviceDictionarySettings({
  onDragActiveChange,
  onlineSources,
}: {
  onDragActiveChange?: (active: boolean) => void;
  onlineSources?: {
    hasSources: boolean;
    content: () => React.ReactNode;
  };
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const [selection, setSelection] = useState<Selection>();
  const dialogLifetime = useRef<AbortController | undefined>(undefined);
  const droppedOrder = useRef<string[] | undefined>(undefined);
  const releaseFrame = useRef<number | undefined>(undefined);
  useEffect(() => {
    return () => {
      if (releaseFrame.current !== undefined)
        cancelAnimationFrame(releaseFrame.current);
    };
  }, []);
  const model = useDeviceDictionaryCatalog(
    isLocalDictionaryAvailable() ? localDictionaryPort : undefined,
  );
  const { catalog, busy, code, pickingFolder } = model.data;
  const { perform } = model.actions;
  const folderPicker = useRef(false);
  const chooseFolder = (folderId?: string) => {
    if (busy || folderPicker.current) return;
    folderPicker.current = true;
    const requestId = dictionaryRequestId();
    void perform(
      folderId
        ? { operation: "reconnect", folderId, requestId }
        : { operation: "link", requestId },
      (result) => {
        const scan = result.operation;
        if (
          scan?.requestId === requestId &&
          scan.phase === "complete" &&
          scan.folderId &&
          !scan.partial &&
          !result.sources.some(
            (source) =>
              source.folderId === scan.folderId && source.status !== "missing",
          )
        ) {
          showNativeNotice({
            message: message("dictionary:linked.noDictionaries"),
          });
        }
      },
    ).finally(() => {
      folderPicker.current = false;
    });
  };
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
  // Retire even a queued removal before the root host takes over on dismissal.
  useLayoutEffect(() => {
    return () => {
      dialogLifetime.current?.abort();
      dialogLifetime.current = undefined;
    };
  }, [selectedFolder?.folderId]);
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
    const toggleSource = () =>
      void perform({
        operation: "enabled",
        installationId: source.installationId,
        enabled: !source.enabled,
      });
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
            onPress={toggleSource}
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
          </Pressable>
          {options("source", source.installationId, source.title)}
          {/* Keep one accessible toggle; the visible checkbox shares its action. */}
          <Pressable
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            disabled={disabled}
            onPress={toggleSource}
            style={[styles.iconButton, styles.trailingCheckbox]}
          >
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
  const hasSources = sources.length > 0 || Boolean(onlineSources?.hasSources);
  if (!deviceAvailable && !onlineSources) return null;
  return (
    <>
      <View testID="device-dictionary-settings" style={styles.panel}>
        <View testID="dictionary-settings-toolbar" style={styles.row}>
          <Text
            accessibilityRole="header"
            className="text-3xl font-serif font-bold"
            style={[styles.sourceTitle, { color: colors.text.primary }]}
          >
            {t("settings:dictionaries.title")}
          </Text>
          {deviceAvailable && (
            <StyledPressable
              accessibilityRole="button"
              accessibilityLabel={t("dictionary:linked.link")}
              hitSlop={4}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => chooseFolder()}
              style={({ pressed }) => [
                styles.button,
                styles.row,
                styles.addButton,
                {
                  backgroundColor: pressed
                    ? colors.action.primaryBgPressed
                    : colors.action.primaryBg,
                },
              ]}
            >
              <FolderPlus size={14} color={colors.action.primaryFg} />
              <Text
                style={[
                  styles.buttonLabel,
                  styles.addButtonLabel,
                  { color: colors.action.primaryFg },
                ]}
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
        {busy && !pickingFolder && (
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
                : "settings:dictionaries.configureServer",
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
                button(t("dictionary:linked.reconnect"), () =>
                  chooseFolder(folder.folderId),
                )}
              {options("folder", folder.folderId, folder.label)}
            </View>
          ))}
        {(sources.length > 0 || onlineSources) && (
          <View testID="dictionary-source-list">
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
                    if (dialogLifetime.current) return;
                    const controller = new AbortController();
                    dialogLifetime.current = controller;
                    void confirmNativeDialog({
                      title: t("dictionary:linked.removeTitle"),
                      message: t("dictionary:linked.removeConfirm", {
                        folder: selectedFolder.label,
                      }),
                      cancelLabel: t("common:actions.cancel"),
                      confirmLabel: t("dictionary:linked.remove"),
                      role: "destructive",
                      signal: controller.signal,
                    }).then((confirmed) => {
                      if (controller.signal.aborted) return;
                      if (!confirmed) {
                        dialogLifetime.current = undefined;
                        return;
                      }
                      setSelection(undefined);
                      void perform({
                        operation: "unlink",
                        folderId: selectedFolder.folderId,
                      });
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
            <NativeDialogHost modal />
          </View>
        </NativeBottomSheet>
      )}
    </>
  );
}
const styles = StyleSheet.create({
  panel: { gap: 12 },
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
  addButton: { minHeight: 36, paddingVertical: 6, gap: 6 },
  addButtonLabel: { fontSize: 12 },
  sourceHeading: { alignItems: "flex-start" },
  originIcon: { height: 20, alignItems: "center", justifyContent: "center" },
  folderTitle: { fontSize: 13, fontWeight: "500" },
  source: { paddingVertical: 12, gap: 8 },
  sourceToggle: { flex: 1, minWidth: 0, minHeight: 44 },
  trailingCheckbox: { alignItems: "flex-end" },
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
