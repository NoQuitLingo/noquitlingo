import { useRef, type ComponentProps } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { ScanLine, X } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";

import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { NativeDialogHost } from "../../components/ui/NativeDialogHost";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { ExpoSettingsSwitch } from "../settings/ExpoSettingsControls";
import { PodcastReplayControls } from "./PodcastReplayControls";

interface SessionToolsSheetProps {
  visible: boolean;
  onDismiss: () => void;
  offsetSeconds: number;
  onOffsetChange: (seconds: number) => void;
  onChooseTranscript?: () => void;
  replay?: ComponentProps<typeof PodcastReplayControls>;
  podcast?: {
    wordFocusEnabled: boolean;
    onWordFocusChange: (enabled: boolean) => void;
    alignmentBusy: boolean;
    onAlign?: () => void;
  };
}

export function SessionToolsSheet({
  visible,
  onDismiss,
  offsetSeconds,
  onOffsetChange,
  onChooseTranscript,
  replay,
  podcast,
}: SessionToolsSheetProps) {
  const { formatter, t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const styles = useThemedStyles(sheetStyles);
  const pendingTranscriptPicker = useRef<(() => void) | undefined>(undefined);

  const handleNativeDismiss = () => {
    const openPicker = pendingTranscriptPicker.current;
    pendingTranscriptPicker.current = undefined;
    onDismiss();
    // Present the dialog after the sheet closes, and only for the same chapter.
    if (openPicker && openPicker === onChooseTranscript) openPicker();
  };

  return (
    <NativeBottomSheet
      visible={visible}
      onDismiss={handleNativeDismiss}
      maxDynamicHeightRatio={0.65}
    >
      <ScrollView
        accessibilityViewIsModal
        contentContainerStyle={styles.content}
        nestedScrollEnabled
        testID="player-session-tools-panel"
      >
        {visible && <NativeDialogHost modal />}
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            {t("player:session.tools")}
          </Text>
          <Pressable
            accessibilityLabel={t("common:actions.close")}
            accessibilityRole="button"
            onPress={onDismiss}
            style={styles.close}
          >
            <X size={19} color={colors.text.secondary} />
          </Pressable>
        </View>

        {replay ? (
          <>
            <PodcastReplayControls {...replay} />
            <View style={styles.divider} />
          </>
        ) : null}

        {podcast ? (
          <>
            <View className="flex-row items-center justify-between gap-3">
              <Text className="flex-1 text-text-primary text-xs">
                {t("player:session.highlightSpokenWords")}
              </Text>
              <ExpoSettingsSwitch
                label={t("player:session.highlightSpokenWords")}
                value={podcast.wordFocusEnabled}
                onValueChange={podcast.onWordFocusChange}
                testID="player-highlight-spoken-words-switch"
              />
            </View>
            <View style={styles.divider} />
          </>
        ) : null}

        {onChooseTranscript ? (
          <>
            <Pressable
              accessibilityRole="button"
              testID="audiobook-transcript-picker-open"
              onPress={() => {
                if (!visible) return;
                pendingTranscriptPicker.current = onChooseTranscript;
                onDismiss();
              }}
              style={styles.choiceRow}
            >
              <Text style={styles.choiceLabel}>
                {t("content:transcriptChoices.title")}
              </Text>
              <ForwardChevronIcon size={17} color={colors.text.secondary} />
            </Pressable>
            <View style={styles.divider} />
          </>
        ) : null}

        <View style={styles.offsetRow}>
          <Text style={styles.offsetLabel}>
            {t("player:session.subtitleOffset")}
          </Text>
          <View className="flex-row items-center gap-1">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("player:session.decreaseOffset")}
              className="h-9 w-9 rounded-lg border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => onOffsetChange(offsetSeconds - 0.1)}
            >
              <Text className="text-text-secondary text-sm">−</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("player:session.resetOffset")}
              className="h-9 min-w-[54px] rounded-lg border border-border-default items-center justify-center px-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => onOffsetChange(0)}
            >
              <Text className="text-text-secondary text-xs">
                {t("player:session.offsetValue", {
                  value: `${offsetSeconds >= 0 ? "+" : ""}${formatter.formatNumber(
                    offsetSeconds,
                    {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1,
                    },
                  )}`,
                })}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("player:session.increaseOffset")}
              className="h-9 w-9 rounded-lg border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => onOffsetChange(offsetSeconds + 0.1)}
            >
              <Text className="text-text-secondary text-sm">+</Text>
            </Pressable>
            {podcast?.onAlign ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("player:alignment.action")}
                accessibilityHint={t(
                  podcast.alignmentBusy
                    ? "player:alignment.busy"
                    : "player:alignment.action",
                )}
                accessibilityState={{
                  busy: podcast.alignmentBusy,
                  disabled: podcast.alignmentBusy,
                }}
                disabled={podcast.alignmentBusy}
                onPress={podcast.onAlign}
                className="h-9 w-9 items-center justify-center rounded-lg border border-border-default"
                style={nativeWindFallbacks.borderDefault}
              >
                {podcast.alignmentBusy ? (
                  <ActivityIndicator
                    size="small"
                    color={colors.text.secondary}
                  />
                ) : (
                  <ScanLine size={16} color={colors.text.secondary} />
                )}
              </Pressable>
            ) : null}
          </View>
        </View>
      </ScrollView>
    </NativeBottomSheet>
  );
}

const sheetStyles = createThemedStyles(({ colors }) => ({
  content: {
    paddingHorizontal: 20,
    paddingTop: 6,
    paddingBottom: 24,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 12,
  },
  title: {
    flex: 1,
    color: colors.text.primary,
    fontSize: 18,
  },
  close: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
    backgroundColor: colors.surface.canvas,
  },
  divider: {
    height: 1,
    marginVertical: 12,
    backgroundColor: colors.border.default,
  },
  choiceRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  choiceLabel: {
    flex: 1,
    color: colors.text.primary,
    fontSize: 15,
  },
  offsetRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  offsetLabel: {
    color: colors.text.primary,
    fontSize: 13,
  },
}));
