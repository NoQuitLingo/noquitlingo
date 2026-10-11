import {
  type DictionaryRuntimeState,
  type DictionarySourceSummary,
} from "@lumoralingo/api";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { OnlineDictionarySelectionControls } from "@lumoralingo/shared/local-dictionaries/view-model";
import { Cloud, Check, GripVertical } from "lucide-react-native";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Sortable, {
  type SortableGridDragEndCallback,
  type SortableGridRenderItem,
} from "react-native-sortables";
import {
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import {
  areDictionarySourceSelectionsEqual,
  normalizeDictionarySourceSelection,
  resolveDictionarySourceSelection,
  toggleDictionarySourceSelection,
} from "./dictionarySourceSelection";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

const DICTIONARY_SOURCE_SAVE_DELAY_MS = 800;
const styles = createThemedStyles(({ colors }) => ({
  checkboxBox: {
    alignItems: "center",
    borderColor: colors.border.subtle,
    borderRadius: 6,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  checkboxBoxChecked: {
    backgroundColor: colors.text.primary,
    borderColor: colors.text.primary,
  },
  checkboxBoxDisabled: {
    opacity: 0.45,
  },
  rowDisabled: {
    opacity: 0.55,
  },
  dragHandle: {
    alignItems: "center",
    borderRadius: 10,
    height: 44,
    justifyContent: "center",
    width: 34,
  },
  dragHandleDisabled: {
    opacity: 0.35,
  },
  optionsSpace: { width: 44 },
  sourceTitle: {
    flex: 1,
    minWidth: 0,
    lineHeight: 20,
    includeFontPadding: false,
  },
  originIcon: { height: 20, alignItems: "center", justifyContent: "center" },
}));

type DictionarySourceSettingsSectionProps = {
  embedded?: boolean;
  onlineLookup?: OnlineDictionarySelectionControls;
  dictionaryMessage: string;
  dictionaryRuntimeState?: DictionaryRuntimeState;
  dictionarySources: DictionarySourceSummary[];
  enabledDictionarySourceIds: string[];
  onDragActiveChange?: (active: boolean) => void;
  onSetEnabledDictionarySourceIds: (
    sourceIds: string[],
  ) => Promise<void> | void;
};

type DictionarySourceRowProps = {
  embedded: boolean;
  activeSourceIndex: number;
  activeSourceCount: number;
  enabled: boolean;
  isLast: boolean;
  onMoveAction: (sourceId: string, offset: number) => void;
  onToggle: (sourceId: string) => void;
  queryable: boolean;
  renderDragHandle?: (handle: ReactNode) => ReactNode;
  source: DictionarySourceSummary;
};

const DictionarySourceRow = memo(function DictionarySourceRow({
  embedded,
  activeSourceIndex,
  activeSourceCount,
  enabled,
  isLast,
  onMoveAction,
  onToggle,
  queryable,
  renderDragHandle,
  source,
}: DictionarySourceRowProps) {
  const { formatter, t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const rowInteractionDisabled = !queryable;
  const rowVisuallyDisabled = !queryable;
  const canMoveUp = enabled && activeSourceIndex > 0;
  const canMoveDown =
    enabled &&
    activeSourceIndex >= 0 &&
    activeSourceIndex < activeSourceCount - 1;
  const canReorder = canMoveUp || canMoveDown;
  const dragHandleColor = canReorder
    ? colors.text.secondary
    : colors.text.muted;
  const handleAccessibilityAction = useCallback(
    (event: { nativeEvent: { actionName: string } }) => {
      if (event.nativeEvent.actionName === "decrement" && canMoveUp) {
        onMoveAction(source.source_id, -1);
      }
      if (event.nativeEvent.actionName === "increment" && canMoveDown) {
        onMoveAction(source.source_id, 1);
      }
    },
    [canMoveDown, canMoveUp, onMoveAction, source.source_id],
  );

  const dragHandle = (
    <Pressable
      accessibilityActions={[
        {
          label: t("settings:dictionaries.source.moveUp"),
          name: "decrement",
        },
        {
          label: t("settings:dictionaries.source.moveDown"),
          name: "increment",
        },
      ]}
      accessibilityLabel={t("settings:dictionaries.source.reorder", {
        name: source.display_name,
      })}
      accessibilityRole="adjustable"
      accessibilityState={{ disabled: !canReorder }}
      disabled={!canReorder}
      onAccessibilityAction={handleAccessibilityAction}
      delayLongPress={120}
      style={[
        themedStyles.dragHandle,
        !canReorder ? themedStyles.dragHandleDisabled : null,
      ]}
    >
      <GripVertical size={18} color={dragHandleColor} />
    </Pressable>
  );

  return (
    <View
      className={`px-3 py-3 ${!isLast ? "border-b border-border-subtle" : ""}`}
      style={[
        !isLast ? nativeWindFallbacks.borderBottomSubtle : null,
        rowVisuallyDisabled ? themedStyles.rowDisabled : null,
      ]}
    >
      <View className={`flex-row items-center ${embedded ? "gap-2" : "gap-3"}`}>
        {renderDragHandle && canReorder
          ? renderDragHandle(dragHandle)
          : dragHandle}
        <TouchableOpacity
          accessibilityLabel={t("settings:dictionaries.source.label", {
            name: source.display_name,
          })}
          accessibilityRole="checkbox"
          accessibilityHint={t("dictionary:sources.online")}
          accessibilityState={{
            checked: enabled,
            disabled: rowInteractionDisabled,
          }}
          activeOpacity={1}
          disabled={rowInteractionDisabled}
          onPress={() => onToggle(source.source_id)}
          className="flex-1"
        >
          <View className="flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <View className="flex-row items-start">
                <View style={themedStyles.originIcon}>
                  <Cloud
                    accessible={false}
                    size={14}
                    color={colors.text.muted}
                  />
                </View>
                <Text
                  className="ml-2 text-sm text-text-primary font-medium"
                  style={themedStyles.sourceTitle}
                >
                  {source.display_name}
                </Text>
              </View>
              <Text className="text-text-muted text-xs mt-1">
                {typeof source.entry_count === "number"
                  ? t("settings:dictionaries.source.summaryWithEntries", {
                      count: source.entry_count,
                      formattedCount: formatter.formatNumber(
                        source.entry_count,
                      ),
                      kind: source.kind,
                    })
                  : source.kind}
              </Text>
            </View>
            <View
              style={[
                themedStyles.checkboxBox,
                enabled ? themedStyles.checkboxBoxChecked : null,
                rowVisuallyDisabled ? themedStyles.checkboxBoxDisabled : null,
              ]}
            >
              {enabled ? (
                <Check size={14} color={colors.surface.canvas} />
              ) : null}
            </View>
          </View>
        </TouchableOpacity>
        {embedded && <View style={themedStyles.optionsSpace} />}
      </View>
    </View>
  );
});

export function DictionarySourceSettingsSection({
  embedded = false,
  onlineLookup,
  dictionaryMessage,
  dictionaryRuntimeState,
  dictionarySources,
  enabledDictionarySourceIds,
  onDragActiveChange,
  onSetEnabledDictionarySourceIds,
}: DictionarySourceSettingsSectionProps) {
  const { formatMessage, t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const [draftDictionarySourceIds, setDraftDictionarySourceIds] = useState<
    string[] | undefined
  >(undefined);
  const [savePending, setSavePending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<MessageDescriptor | null>(null);
  const activeDictionarySourceIdsRef = useRef<string[]>([]);
  const dictionarySourceIdsRef = useRef<string[] | undefined>(undefined);
  const persistedSourceIdsRef = useRef(enabledDictionarySourceIds);
  const localIntentRef = useRef(false);
  const dictionarySourceOrderRef = useRef<string[]>([]);
  const onSetEnabledDictionarySourceIdsRef = useRef(
    onSetEnabledDictionarySourceIds,
  );
  const readyDictionarySourceIdsRef = useRef<string[]>([]);
  const ignoreExternalOrderSyncRef = useRef(false);
  const pendingSortableSaveSourceIdsRef = useRef<string[] | null>(null);
  const sortableDragActiveRef = useRef(false);
  const releaseSettledFrameRef = useRef<number | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveSourceIdsRef = useRef<string[] | null>(null);
  const failedSaveSourceIdsRef = useRef<string[] | null>(null);
  const failedOnlineEnableRef = useRef<string | null>(null);
  const saveRunIdRef = useRef(0);

  const readyDictionarySourceIds = useMemo(
    () =>
      dictionarySources
        .filter(
          (source) =>
            source.status === "ready" && source.capabilities.includes("entry"),
        )
        .map((source) => source.source_id),
    [dictionarySources],
  );
  const dictionaryUnavailable = dictionaryRuntimeState
    ? dictionaryRuntimeState !== "ready"
    : readyDictionarySourceIds.length === 0;
  useLayoutEffect(() => {
    readyDictionarySourceIdsRef.current = readyDictionarySourceIds;
    onSetEnabledDictionarySourceIdsRef.current =
      onSetEnabledDictionarySourceIds;
    persistedSourceIdsRef.current = enabledDictionarySourceIds;
  }, [
    readyDictionarySourceIds,
    onSetEnabledDictionarySourceIds,
    enabledDictionarySourceIds,
  ]);
  const dictionarySourceById = useMemo(
    () =>
      new Map(dictionarySources.map((source) => [source.source_id, source])),
    [dictionarySources],
  );
  const readyDictionarySourceIdsKey = readyDictionarySourceIds.join("|");
  const enabledDictionarySourceIdsKey = enabledDictionarySourceIds.join("|");
  const draftDictionarySourceIdsKey = draftDictionarySourceIds?.join("|");
  const persistedDictionarySourceIds = enabledDictionarySourceIds;
  const activeDictionarySourceIds =
    onlineLookup?.allowed === false
      ? []
      : resolveDictionarySourceSelection(
          draftDictionarySourceIds ?? enabledDictionarySourceIds,
          readyDictionarySourceIds,
        );
  useLayoutEffect(() => {
    activeDictionarySourceIdsRef.current = activeDictionarySourceIds;
  }, [activeDictionarySourceIds]);
  const orderedDictionarySources = useMemo(
    () => [
      ...activeDictionarySourceIds
        .map((sourceId) => dictionarySourceById.get(sourceId))
        .filter(
          (source): source is DictionarySourceSummary => source !== undefined,
        ),
      ...dictionarySources.filter(
        (source) => !activeDictionarySourceIds.includes(source.source_id),
      ),
    ],
    [activeDictionarySourceIds, dictionarySourceById, dictionarySources],
  );
  const activeDictionarySourceIdSet = useMemo(
    () => new Set(activeDictionarySourceIds),
    [activeDictionarySourceIds],
  );
  const hasUnsavedChanges = !areDictionarySourceSelectionsEqual(
    draftDictionarySourceIds ?? persistedDictionarySourceIds,
    persistedDictionarySourceIds,
  );

  const getPreferredDictionarySourceOrder = useCallback(
    () =>
      normalizeDictionarySourceSelection(
        [
          ...dictionarySourceOrderRef.current,
          ...activeDictionarySourceIdsRef.current,
          ...readyDictionarySourceIdsRef.current,
        ],
        readyDictionarySourceIdsRef.current,
      ),
    [],
  );

  const rememberDictionarySourceOrder = useCallback(
    (sourceIds: string[]) => {
      dictionarySourceOrderRef.current = normalizeDictionarySourceSelection(
        [...sourceIds, ...getPreferredDictionarySourceOrder()],
        readyDictionarySourceIdsRef.current,
      );
    },
    [getPreferredDictionarySourceOrder],
  );

  const runAfterReleaseSettles = useCallback((callback: () => void) => {
    if (releaseSettledFrameRef.current !== null) {
      cancelAnimationFrame(releaseSettledFrameRef.current);
    }

    releaseSettledFrameRef.current = requestAnimationFrame(() => {
      releaseSettledFrameRef.current = requestAnimationFrame(() => {
        releaseSettledFrameRef.current = null;
        callback();
      });
    });
  }, []);

  useEffect(() => {
    if (ignoreExternalOrderSyncRef.current) return;
    if (
      pendingSaveSourceIdsRef.current ||
      failedSaveSourceIdsRef.current ||
      savePending ||
      saving
    )
      return;
    if (localIntentRef.current) {
      if (
        !dictionarySourceIdsRef.current ||
        !areDictionarySourceSelectionsEqual(
          dictionarySourceIdsRef.current,
          persistedDictionarySourceIds,
        )
      )
        return;
      localIntentRef.current = false;
    }
    dictionarySourceIdsRef.current = persistedDictionarySourceIds;
    rememberDictionarySourceOrder(persistedDictionarySourceIds);
    if (
      areDictionarySourceSelectionsEqual(
        draftDictionarySourceIds ?? persistedDictionarySourceIds,
        persistedDictionarySourceIds,
      )
    ) {
      return;
    }
    setDraftDictionarySourceIds(persistedDictionarySourceIds);
  }, [
    draftDictionarySourceIdsKey,
    enabledDictionarySourceIdsKey,
    hasUnsavedChanges,
    readyDictionarySourceIdsKey,
    savePending,
    saving,
  ]);

  useEffect(
    () => () => {
      if (releaseSettledFrameRef.current !== null) {
        cancelAnimationFrame(releaseSettledFrameRef.current);
        releaseSettledFrameRef.current = null;
      }
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pendingSourceIds = pendingSaveSourceIdsRef.current;
      if (pendingSourceIds) {
        pendingSaveSourceIdsRef.current = null;
        setSavePending(false);
        void Promise.resolve(
          onSetEnabledDictionarySourceIdsRef.current(pendingSourceIds),
        ).catch((error) => {
          reportMobileActionFailure(error, {
            operation: "settings.dictionary_sources.flush",
            severity: "warning",
          });
        });
      }
    },
    [],
  );

  const scheduleSaveDictionarySources = useCallback((sourceIds: string[]) => {
    pendingSaveSourceIdsRef.current = sourceIds;
    failedSaveSourceIdsRef.current = null;
    setSaveError(null);
    setSavePending(true);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const pendingSourceIds = pendingSaveSourceIdsRef.current;
      pendingSaveSourceIdsRef.current = null;
      setSavePending(false);
      if (!pendingSourceIds) {
        return;
      }
      const saveRunId = saveRunIdRef.current + 1;
      saveRunIdRef.current = saveRunId;
      setSaving(true);
      void Promise.resolve(
        onSetEnabledDictionarySourceIdsRef.current(pendingSourceIds),
      )
        .catch((error) => {
          reportMobileActionFailure(error, {
            operation: "settings.dictionary_sources.save",
          });
          if (saveRunIdRef.current === saveRunId) {
            failedSaveSourceIdsRef.current = pendingSourceIds;
            setSaveError(
              describeMessage("settings:dictionaries.source.saveError"),
            );
          }
        })
        .finally(() => {
          if (saveRunIdRef.current === saveRunId) {
            setSaving(false);
          }
        });
    }, DICTIONARY_SOURCE_SAVE_DELAY_MS);
  }, []);

  const getCurrentDictionarySourceIds = useCallback(
    () =>
      localIntentRef.current
        ? (dictionarySourceIdsRef.current ?? persistedSourceIdsRef.current)
        : persistedSourceIdsRef.current,
    [],
  );

  const handleToggleDictionarySource = useCallback(
    async (sourceId: string) => {
      if (!readyDictionarySourceIdsRef.current.includes(sourceId)) return;
      if (onlineLookup?.allowed === false) {
        if (!onlineLookup.ready) return;
        setSaveError(null);
        failedOnlineEnableRef.current = null;
        try {
          await onlineLookup.enable(async () => {
            // Previously selected but blocked sources must not become enabled
            // as a side effect of consenting to this one checkbox.
            const nextSourceIds = [sourceId];
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
            pendingSaveSourceIdsRef.current = null;
            failedSaveSourceIdsRef.current = null;
            setSavePending(false);
            await onSetEnabledDictionarySourceIdsRef.current(nextSourceIds);
            dictionarySourceIdsRef.current = nextSourceIds;
            localIntentRef.current = true;
            rememberDictionarySourceOrder(nextSourceIds);
            setDraftDictionarySourceIds(nextSourceIds);
          });
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "settings.dictionary_sources.enable",
          });
          failedOnlineEnableRef.current = sourceId;
          setSaveError(
            describeMessage("settings:dictionaries.source.saveError"),
          );
        }
        return;
      }
      const currentSourceIds = getCurrentDictionarySourceIds();
      const readyNext = toggleDictionarySourceSelection(
        currentSourceIds,
        readyDictionarySourceIdsRef.current,
        sourceId,
        getPreferredDictionarySourceOrder(),
      );
      const nextSourceIds = [
        ...readyNext,
        ...currentSourceIds.filter(
          (id) => !readyDictionarySourceIdsRef.current.includes(id),
        ),
      ];

      if (areDictionarySourceSelectionsEqual(currentSourceIds, nextSourceIds)) {
        return;
      }

      dictionarySourceIdsRef.current = nextSourceIds;
      localIntentRef.current = true;
      if (nextSourceIds.includes(sourceId)) {
        rememberDictionarySourceOrder(nextSourceIds);
      }
      setDraftDictionarySourceIds(nextSourceIds);
      scheduleSaveDictionarySources(nextSourceIds);
      if (readyNext.length === 0) void onlineLookup?.disable();
    },
    [
      getCurrentDictionarySourceIds,
      getPreferredDictionarySourceOrder,
      onlineLookup,
      rememberDictionarySourceOrder,
      scheduleSaveDictionarySources,
    ],
  );

  const retryDictionarySourceSave = useCallback(() => {
    const failedOnlineSource = failedOnlineEnableRef.current;
    if (failedOnlineSource) {
      void handleToggleDictionarySource(failedOnlineSource);
      return;
    }
    const failedSourceIds = failedSaveSourceIdsRef.current;
    if (failedSourceIds) scheduleSaveDictionarySources(failedSourceIds);
  }, [handleToggleDictionarySource, scheduleSaveDictionarySources]);

  const handleMoveDictionarySource = useCallback(
    (sourceId: string, offset: number) => {
      const currentSourceIds = resolveDictionarySourceSelection(
        getCurrentDictionarySourceIds(),
        readyDictionarySourceIdsRef.current,
      );
      const sourceIndex = currentSourceIds.indexOf(sourceId);
      const targetIndex = sourceIndex + offset;
      if (
        sourceIndex < 0 ||
        targetIndex < 0 ||
        targetIndex >= currentSourceIds.length
      ) {
        return;
      }

      const nextSourceIds = [...currentSourceIds];
      [nextSourceIds[sourceIndex], nextSourceIds[targetIndex]] = [
        nextSourceIds[targetIndex],
        nextSourceIds[sourceIndex],
      ];
      nextSourceIds.push(
        ...getCurrentDictionarySourceIds().filter(
          (id) => !readyDictionarySourceIdsRef.current.includes(id),
        ),
      );

      dictionarySourceIdsRef.current = nextSourceIds;
      localIntentRef.current = true;
      rememberDictionarySourceOrder(nextSourceIds);
      setDraftDictionarySourceIds(nextSourceIds);
      scheduleSaveDictionarySources(nextSourceIds);
    },
    [
      getCurrentDictionarySourceIds,
      rememberDictionarySourceOrder,
      scheduleSaveDictionarySources,
    ],
  );

  const finishSortableDragAfterDrop = useCallback(() => {
    if (!sortableDragActiveRef.current) return;

    sortableDragActiveRef.current = false;
    onDragActiveChange?.(false);

    runAfterReleaseSettles(() => {
      ignoreExternalOrderSyncRef.current = false;
      const sourceIdsToSave = pendingSortableSaveSourceIdsRef.current;
      pendingSortableSaveSourceIdsRef.current = null;

      if (sourceIdsToSave) {
        setTimeout(() => {
          scheduleSaveDictionarySources(sourceIdsToSave);
        }, 0);
      }
    });
  }, [
    onDragActiveChange,
    runAfterReleaseSettles,
    scheduleSaveDictionarySources,
  ]);

  const handleDictionaryDragEnd = useCallback<
    SortableGridDragEndCallback<DictionarySourceSummary>
  >(
    ({ data, fromIndex, toIndex }) => {
      const nextSourceIds = [
        ...data
          .filter((source) => activeDictionarySourceIdSet.has(source.source_id))
          .map((source) => source.source_id),
        ...getCurrentDictionarySourceIds().filter(
          (id) => !readyDictionarySourceIdsRef.current.includes(id),
        ),
      ];
      const currentSourceIds = resolveDictionarySourceSelection(
        getCurrentDictionarySourceIds(),
        readyDictionarySourceIdsRef.current,
      );
      if (areDictionarySourceSelectionsEqual(currentSourceIds, nextSourceIds)) {
        return;
      }

      dictionarySourceIdsRef.current = nextSourceIds;
      localIntentRef.current = true;
      rememberDictionarySourceOrder(nextSourceIds);
      setDraftDictionarySourceIds((currentSourceIds) =>
        currentSourceIds !== undefined &&
        areDictionarySourceSelectionsEqual(currentSourceIds, nextSourceIds)
          ? currentSourceIds
          : nextSourceIds,
      );
      if (fromIndex !== toIndex) {
        pendingSortableSaveSourceIdsRef.current = nextSourceIds;
      }
    },
    [
      getCurrentDictionarySourceIds,
      rememberDictionarySourceOrder,
      activeDictionarySourceIdSet,
    ],
  );

  const handleDictionaryDragStart = useCallback(() => {
    sortableDragActiveRef.current = true;
    ignoreExternalOrderSyncRef.current = true;
    pendingSortableSaveSourceIdsRef.current = null;
    onDragActiveChange?.(true);
  }, [onDragActiveChange]);

  const renderSortableDictionarySource = useCallback<
    SortableGridRenderItem<DictionarySourceSummary>
  >(
    ({ index, item }) => {
      const activeSourceIndex = activeDictionarySourceIds.indexOf(
        item.source_id,
      );
      const enabled = activeSourceIndex >= 0;
      const queryable =
        item.status === "ready" &&
        item.capabilities.includes("entry") &&
        onlineLookup?.ready !== false;

      return (
        <DictionarySourceRow
          embedded={embedded}
          activeSourceCount={activeDictionarySourceIds.length}
          activeSourceIndex={activeSourceIndex}
          enabled={enabled}
          isLast={index >= orderedDictionarySources.length - 1}
          onMoveAction={handleMoveDictionarySource}
          onToggle={handleToggleDictionarySource}
          queryable={queryable}
          renderDragHandle={(handle) => (
            <Sortable.Handle>{handle}</Sortable.Handle>
          )}
          source={item}
        />
      );
    },
    [
      activeDictionarySourceIds,
      embedded,
      handleMoveDictionarySource,
      handleToggleDictionarySource,
      onlineLookup?.ready,
      orderedDictionarySources.length,
    ],
  );

  return (
    <View className={embedded ? "gap-3" : "p-4 gap-3"}>
      <View
        className={
          embedded
            ? undefined
            : "rounded-xl border border-border-subtle bg-surface-canvas"
        }
        style={embedded ? undefined : nativeWindFallbacks.borderSubtle}
      >
        {dictionaryUnavailable ? (
          embedded ? null : (
            <View className="px-3 py-4">
              <Text className="font-medium text-text-primary">
                {t("settings:dictionaries.unavailableTitle")}
              </Text>
              <Text className="mt-1 text-sm leading-5 text-text-muted">
                {t("settings:dictionaries.unavailableDescription")}
              </Text>
            </View>
          )
        ) : (
          <>
            <Sortable.Grid
              activeItemOpacity={1}
              activeItemScale={1}
              activeItemShadowOpacity={0}
              autoScrollEnabled={false}
              columns={1}
              customHandle
              data={orderedDictionarySources}
              dimensionsAnimationType="none"
              dragActivationDelay={120}
              inactiveItemOpacity={1}
              inactiveItemScale={1}
              keyExtractor={(source) => source.source_id}
              onActiveItemDropped={finishSortableDragAfterDrop}
              onDragStart={handleDictionaryDragStart}
              onDragEnd={handleDictionaryDragEnd}
              overDrag="vertical"
              renderItem={renderSortableDictionarySource}
              rowGap={0}
              strategy="insert"
            />
          </>
        )}
      </View>

      {saveError ? (
        <View
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          className="rounded-xl border border-border-default bg-surface-canvas p-3"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm leading-5 text-text-secondary">
            {formatMessage(saveError)}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            className="mt-2 self-start rounded-lg bg-action-primary-bg px-3 py-2"
            onPress={retryDictionarySourceSave}
          >
            <Text className="text-xs font-semibold text-text-inverse">
              {t("common:actions.retry")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {dictionaryMessage && !dictionaryUnavailable ? (
        <Text className="text-action-primary-bg text-xs leading-5">
          {dictionaryMessage}
        </Text>
      ) : null}
    </View>
  );
}
