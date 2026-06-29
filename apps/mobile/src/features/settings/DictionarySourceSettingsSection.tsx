import { type DictionarySourceSummary } from "@lumoralingo/api";
import { ArrowDown, ArrowUp, BookOpen, Check } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens } from "../../styles/tokens";
import {
  areDictionarySourceSelectionsEqual,
  normalizeDictionarySourceSelection,
  resolveDictionarySourceSelection,
  toggleDictionarySourceSelection,
} from "./dictionarySourceSelection";

const DICTIONARY_SOURCE_SAVE_DELAY_MS = 800;

const styles = StyleSheet.create({
  checkboxBox: {
    alignItems: "center",
    borderColor: colorTokens.border.subtle,
    borderRadius: 6,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  checkboxBoxChecked: {
    backgroundColor: colorTokens.text.primary,
    borderColor: colorTokens.text.primary,
  },
  checkboxBoxDisabled: {
    opacity: 0.45,
  },
  rowDisabled: {
    opacity: 0.55,
  },
  orderButton: {
    alignItems: "center",
    borderColor: colorTokens.border.subtle,
    borderRadius: 8,
    borderWidth: 1,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  orderButtonDisabled: {
    borderColor: colorTokens.border.subtle,
  },
});

type DictionarySourceSettingsSectionProps = {
  dictionaryMessage: string;
  dictionarySources: DictionarySourceSummary[];
  enabledDictionarySourceIds: string[];
  onSetEnabledDictionarySourceIds: (
    sourceIds: string[],
  ) => Promise<void> | void;
};

type DictionarySourceRowProps = {
  activeSourceIndex: number;
  activeSourceCount: number;
  enabled: boolean;
  isLast: boolean;
  onMove: (sourceId: string, direction: -1 | 1) => void;
  onToggle: (sourceId: string) => void;
  queryable: boolean;
  source: DictionarySourceSummary;
};

const DictionarySourceRow = memo(function DictionarySourceRow({
  activeSourceIndex,
  activeSourceCount,
  enabled,
  isLast,
  onMove,
  onToggle,
  queryable,
  source,
}: DictionarySourceRowProps) {
  const rowInteractionDisabled =
    !queryable || (enabled && activeSourceCount <= 1);
  const rowVisuallyDisabled = !queryable;
  const moveUpDisabled = !enabled || activeSourceIndex <= 0;
  const moveDownDisabled =
    !enabled ||
    activeSourceIndex < 0 ||
    activeSourceIndex >= activeSourceCount - 1;
  const moveUpIconColor = moveUpDisabled
    ? colorTokens.text.muted
    : colorTokens.text.secondary;
  const moveDownIconColor = moveDownDisabled
    ? colorTokens.text.muted
    : colorTokens.text.secondary;

  return (
    <View
      className={`px-3 py-3 ${!isLast ? "border-b border-border-subtle" : ""}`}
      style={[
        !isLast ? nativeWindFallbacks.borderBottomSubtle : null,
        rowVisuallyDisabled ? styles.rowDisabled : null,
      ]}
    >
      <View className="flex-row items-start justify-between gap-3">
        <TouchableOpacity
          accessibilityLabel={`${source.display_name} dictionary source`}
          accessibilityRole="checkbox"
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
              <View className="flex-row items-center">
                <BookOpen
                  size={14}
                  color={
                    enabled ? colorTokens.text.primary : colorTokens.text.muted
                  }
                />
                <Text className="ml-2 text-text-primary font-medium">
                  {source.display_name}
                </Text>
              </View>
              <Text className="text-text-muted text-xs mt-1">
                {source.source_id} | {source.kind} | {source.status}
                {typeof source.entry_count === "number"
                  ? ` | ${source.entry_count.toLocaleString()} entries`
                  : ""}
              </Text>
            </View>
            <View
              style={[
                styles.checkboxBox,
                enabled ? styles.checkboxBoxChecked : null,
                rowVisuallyDisabled ? styles.checkboxBoxDisabled : null,
              ]}
            >
              {enabled ? (
                <Check size={14} color={colorTokens.surface.canvas} />
              ) : null}
            </View>
          </View>
        </TouchableOpacity>
        <View className="flex-row gap-1">
          <Pressable
            accessibilityLabel={`Move ${source.display_name} up`}
            accessibilityRole="button"
            accessibilityState={{ disabled: moveUpDisabled }}
            onPress={() => {
              if (!moveUpDisabled) {
                onMove(source.source_id, -1);
              }
            }}
            style={[
              styles.orderButton,
              moveUpDisabled ? styles.orderButtonDisabled : null,
            ]}
          >
            <ArrowUp size={14} color={moveUpIconColor} />
          </Pressable>
          <Pressable
            accessibilityLabel={`Move ${source.display_name} down`}
            accessibilityRole="button"
            accessibilityState={{ disabled: moveDownDisabled }}
            onPress={() => {
              if (!moveDownDisabled) {
                onMove(source.source_id, 1);
              }
            }}
            style={[
              styles.orderButton,
              moveDownDisabled ? styles.orderButtonDisabled : null,
            ]}
          >
            <ArrowDown size={14} color={moveDownIconColor} />
          </Pressable>
        </View>
      </View>
    </View>
  );
});

export function DictionarySourceSettingsSection({
  dictionaryMessage,
  dictionarySources,
  enabledDictionarySourceIds,
  onSetEnabledDictionarySourceIds,
}: DictionarySourceSettingsSectionProps) {
  const [draftDictionarySourceIds, setDraftDictionarySourceIds] = useState<
    string[]
  >([]);
  const [savePending, setSavePending] = useState(false);
  const [saving, setSaving] = useState(false);
  const activeDictionarySourceIdsRef = useRef<string[]>([]);
  const dictionarySourceIdsRef = useRef<string[]>([]);
  const dictionarySourceOrderRef = useRef<string[]>([]);
  const onSetEnabledDictionarySourceIdsRef = useRef(
    onSetEnabledDictionarySourceIds,
  );
  const readyDictionarySourceIdsRef = useRef<string[]>([]);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveSourceIdsRef = useRef<string[] | null>(null);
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
  readyDictionarySourceIdsRef.current = readyDictionarySourceIds;
  onSetEnabledDictionarySourceIdsRef.current = onSetEnabledDictionarySourceIds;
  const dictionarySourceById = useMemo(
    () =>
      new Map(dictionarySources.map((source) => [source.source_id, source])),
    [dictionarySources],
  );
  const readyDictionarySourceIdsKey = readyDictionarySourceIds.join("|");
  const enabledDictionarySourceIdsKey = enabledDictionarySourceIds.join("|");
  const draftDictionarySourceIdsKey = draftDictionarySourceIds.join("|");
  const persistedDictionarySourceIds = resolveDictionarySourceSelection(
    enabledDictionarySourceIds,
    readyDictionarySourceIds,
  );
  const activeDictionarySourceIds = resolveDictionarySourceSelection(
    draftDictionarySourceIds.length > 0
      ? draftDictionarySourceIds
      : enabledDictionarySourceIds,
    readyDictionarySourceIds,
  );
  activeDictionarySourceIdsRef.current = activeDictionarySourceIds;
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
  const hasUnsavedChanges = !areDictionarySourceSelectionsEqual(
    activeDictionarySourceIds,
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

  useEffect(() => {
    if (hasUnsavedChanges || savePending || saving) return;
    dictionarySourceIdsRef.current = persistedDictionarySourceIds;
    rememberDictionarySourceOrder(persistedDictionarySourceIds);
    if (
      areDictionarySourceSelectionsEqual(
        draftDictionarySourceIds,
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
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pendingSourceIds = pendingSaveSourceIdsRef.current;
      if (pendingSourceIds) {
        pendingSaveSourceIdsRef.current = null;
        setSavePending(false);
        void onSetEnabledDictionarySourceIdsRef.current(pendingSourceIds);
      }
    },
    [],
  );

  const scheduleSaveDictionarySources = useCallback((sourceIds: string[]) => {
    pendingSaveSourceIdsRef.current = sourceIds;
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
          console.warn("Failed to save dictionary source preferences", error);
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
      dictionarySourceIdsRef.current.length > 0
        ? dictionarySourceIdsRef.current
        : activeDictionarySourceIdsRef.current,
    [],
  );

  const handleToggleDictionarySource = useCallback(
    (sourceId: string) => {
      const currentSourceIds = getCurrentDictionarySourceIds();
      const nextSourceIds = toggleDictionarySourceSelection(
        currentSourceIds,
        readyDictionarySourceIdsRef.current,
        sourceId,
        getPreferredDictionarySourceOrder(),
      );

      if (areDictionarySourceSelectionsEqual(currentSourceIds, nextSourceIds)) {
        return;
      }

      dictionarySourceIdsRef.current = nextSourceIds;
      if (nextSourceIds.includes(sourceId)) {
        rememberDictionarySourceOrder(nextSourceIds);
      }
      setDraftDictionarySourceIds(nextSourceIds);
      scheduleSaveDictionarySources(nextSourceIds);
    },
    [
      getCurrentDictionarySourceIds,
      getPreferredDictionarySourceOrder,
      rememberDictionarySourceOrder,
      scheduleSaveDictionarySources,
    ],
  );

  const handleMoveDictionarySource = useCallback(
    (sourceId: string, direction: -1 | 1) => {
      const currentSourceIds = resolveDictionarySourceSelection(
        getCurrentDictionarySourceIds(),
        readyDictionarySourceIdsRef.current,
      );
      const sourceIndex = currentSourceIds.indexOf(sourceId);
      const targetIndex = sourceIndex + direction;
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

      dictionarySourceIdsRef.current = nextSourceIds;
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

  return (
    <View className="p-4 gap-3">
      <Text className="text-text-muted text-xs leading-5">
        Select ready dictionary sources for lookup. Changes save automatically;
        at least one ready source stays active.
      </Text>

      <View
        className="rounded-xl border border-border-subtle bg-surface-canvas overflow-hidden"
        style={nativeWindFallbacks.borderSubtle}
      >
        {dictionarySources.length === 0 ? (
          <View className="px-3 py-3">
            <Text className="text-text-muted text-sm">
              No runtime dictionary artifacts are registered.
            </Text>
          </View>
        ) : (
          orderedDictionarySources.map((source, index) => {
            const queryable =
              source.status === "ready" &&
              source.capabilities.includes("entry");
            const enabled =
              queryable && activeDictionarySourceIds.includes(source.source_id);
            const activeSourceIndex = activeDictionarySourceIds.indexOf(
              source.source_id,
            );
            return (
              <DictionarySourceRow
                key={source.source_id}
                activeSourceCount={activeDictionarySourceIds.length}
                activeSourceIndex={activeSourceIndex}
                enabled={enabled}
                isLast={index >= orderedDictionarySources.length - 1}
                onMove={handleMoveDictionarySource}
                onToggle={handleToggleDictionarySource}
                queryable={queryable}
                source={source}
              />
            );
          })
        )}
      </View>

      {dictionaryMessage ? (
        <Text className="text-action-primary-bg text-xs leading-5">
          {dictionaryMessage}
        </Text>
      ) : null}
    </View>
  );
}
