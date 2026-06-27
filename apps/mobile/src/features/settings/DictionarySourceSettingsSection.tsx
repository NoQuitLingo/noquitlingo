import { type DictionarySourceSummary } from "@lumoralingo/api";
import { ArrowDown, ArrowUp, BookOpen, Check, RefreshCw } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens } from "../../styles/tokens";
import {
  areDictionarySourceSelectionsEqual,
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
  statusIndicatorSlot: {
    alignItems: "center",
    width: 18,
  },
  statusRow: {
    minHeight: 20,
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
    opacity: 0.35,
  },
});

type DictionarySourceSettingsSectionProps = {
  dictionaryBusy: boolean;
  dictionaryMessage: string;
  dictionarySources: DictionarySourceSummary[];
  enabledDictionarySourceIds: string[];
  onRefreshDictionarySources: () => void;
  onSetEnabledDictionarySourceIds: (sourceIds: string[]) => Promise<void> | void;
};

export function DictionarySourceSettingsSection({
  dictionaryBusy,
  dictionaryMessage,
  dictionarySources,
  enabledDictionarySourceIds,
  onRefreshDictionarySources,
  onSetEnabledDictionarySourceIds,
}: DictionarySourceSettingsSectionProps) {
  const [draftDictionarySourceIds, setDraftDictionarySourceIds] = useState<
    string[]
  >([]);
  const [savePending, setSavePending] = useState(false);
  const [saving, setSaving] = useState(false);
  const dictionarySourceIdsRef = useRef<string[]>([]);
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
  const dictionarySourceById = useMemo(
    () => new Map(dictionarySources.map((source) => [source.source_id, source])),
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

  useEffect(() => {
    if (hasUnsavedChanges || savePending || saving) return;
    dictionarySourceIdsRef.current = persistedDictionarySourceIds;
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
        void onSetEnabledDictionarySourceIds(pendingSourceIds);
      }
    },
    [onSetEnabledDictionarySourceIds],
  );

  const scheduleSaveDictionarySources = (sourceIds: string[]) => {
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
      void Promise.resolve(onSetEnabledDictionarySourceIds(pendingSourceIds))
        .catch((error) => {
          console.warn("Failed to save dictionary source preferences", error);
        })
        .finally(() => {
          if (saveRunIdRef.current === saveRunId) {
            setSaving(false);
          }
        });
    }, DICTIONARY_SOURCE_SAVE_DELAY_MS);
  };

  const getCurrentDictionarySourceIds = () =>
    dictionarySourceIdsRef.current.length > 0
      ? dictionarySourceIdsRef.current
      : activeDictionarySourceIds;

  const handleToggleDictionarySource = (sourceId: string) => {
    const currentSourceIds = getCurrentDictionarySourceIds();
    const nextSourceIds = toggleDictionarySourceSelection(
      currentSourceIds,
      readyDictionarySourceIds,
      sourceId,
    );

    if (areDictionarySourceSelectionsEqual(currentSourceIds, nextSourceIds)) {
      return;
    }

    dictionarySourceIdsRef.current = nextSourceIds;
    setDraftDictionarySourceIds(nextSourceIds);
    scheduleSaveDictionarySources(nextSourceIds);
  };

  const handleMoveDictionarySource = (sourceId: string, direction: -1 | 1) => {
    const currentSourceIds = resolveDictionarySourceSelection(
      getCurrentDictionarySourceIds(),
      readyDictionarySourceIds,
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
    setDraftDictionarySourceIds(nextSourceIds);
    scheduleSaveDictionarySources(nextSourceIds);
  };

  const saveStatusMessage = saving
    ? "Saving dictionary sources..."
    : savePending
      ? "Auto-saving shortly..."
      : hasUnsavedChanges
        ? "Dictionary source changes pending."
        : "";

  return (
    <View className="p-4 gap-3">
      <View className="flex-row gap-2">
        <View
          className="flex-1 rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3"
          style={nativeWindFallbacks.borderSubtle}
        >
          <Text className="text-text-muted text-xs uppercase">Querying</Text>
          <Text className="text-text-primary text-lg font-bold mt-1">
            {activeDictionarySourceIds.length} of{" "}
            {readyDictionarySourceIds.length}
          </Text>
        </View>
        <TouchableOpacity
          onPress={onRefreshDictionarySources}
          disabled={dictionaryBusy}
          className="rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3 items-center justify-center"
          style={nativeWindFallbacks.borderSubtle}
        >
          {dictionaryBusy ? (
            <ActivityIndicator size="small" color={colorTokens.text.muted} />
          ) : (
            <RefreshCw size={14} color={colorTokens.text.muted} />
          )}
        </TouchableOpacity>
      </View>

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
            const rowInteractionDisabled =
              !queryable || (enabled && activeDictionarySourceIds.length <= 1);
            const rowVisuallyDisabled = !queryable;
            return (
              <View
                key={source.source_id}
                className={`px-3 py-3 ${index < orderedDictionarySources.length - 1 ? "border-b border-border-subtle" : ""}`}
                style={[
                  index < orderedDictionarySources.length - 1
                    ? nativeWindFallbacks.borderBottomSubtle
                    : null,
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
                    onPress={() => handleToggleDictionarySource(source.source_id)}
                    className="flex-1"
                  >
                    <View className="flex-row items-start justify-between gap-3">
                      <View className="flex-1">
                        <View className="flex-row items-center">
                          <BookOpen
                            size={14}
                            color={
                              enabled
                                ? colorTokens.text.primary
                                : colorTokens.text.muted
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
                    <TouchableOpacity
                      accessibilityLabel={`Move ${source.display_name} up`}
                      accessibilityRole="button"
                      disabled={!enabled || activeSourceIndex <= 0}
                      onPress={() =>
                        handleMoveDictionarySource(source.source_id, -1)
                      }
                      style={[
                        styles.orderButton,
                        !enabled || activeSourceIndex <= 0
                          ? styles.orderButtonDisabled
                          : null,
                      ]}
                    >
                      <ArrowUp size={14} color={colorTokens.text.muted} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      accessibilityLabel={`Move ${source.display_name} down`}
                      accessibilityRole="button"
                      disabled={
                        !enabled ||
                        activeSourceIndex < 0 ||
                        activeSourceIndex >= activeDictionarySourceIds.length - 1
                      }
                      onPress={() =>
                        handleMoveDictionarySource(source.source_id, 1)
                      }
                      style={[
                        styles.orderButton,
                        !enabled ||
                        activeSourceIndex < 0 ||
                        activeSourceIndex >= activeDictionarySourceIds.length - 1
                          ? styles.orderButtonDisabled
                          : null,
                      ]}
                    >
                      <ArrowDown size={14} color={colorTokens.text.muted} />
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            );
          })
        )}
      </View>

      <View className="flex-row items-center" style={styles.statusRow}>
        <View style={styles.statusIndicatorSlot}>
          {saving ? (
            <ActivityIndicator size="small" color={colorTokens.text.muted} />
          ) : null}
        </View>
        {saveStatusMessage ? (
          <Text className="text-text-muted text-xs ml-2">
            {saveStatusMessage}
          </Text>
        ) : null}
      </View>

      {dictionaryMessage ? (
        <Text className="text-action-primary-bg text-xs leading-5">
          {dictionaryMessage}
        </Text>
      ) : null}
    </View>
  );
}
