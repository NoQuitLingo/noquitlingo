import { ActivityIndicator, Pressable, View } from "react-native";
import { LayoutText as Text } from "../../components/ui/ChromeText";
import { Minus, Plus, Square } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import {
  PODCAST_ACTION_OUTLINE,
  PODCAST_ACTION_MIN_WIDTH,
  PODCAST_ACTION_TARGET,
} from "./playerLayout";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

interface PodcastLiveCaptionControlProps {
  enabled: boolean;
  expanded: boolean;
  connecting: boolean;
  unavailable: boolean;
  unavailableMessage: string;
  timingLabel: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onPress: () => void;
  onDecrease: () => void;
  onIncrease: () => void;
}

export function PodcastLiveCaptionControl({
  enabled,
  expanded,
  connecting,
  unavailable,
  unavailableMessage,
  timingLabel,
  canDecrease,
  canIncrease,
  onPress,
  onDecrease,
  onIncrease,
}: PodcastLiveCaptionControlProps) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(controlStyles);
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const showStepper = enabled && expanded;

  return (
    <View
      style={[styles.shell, showStepper ? styles.expanded : styles.collapsed]}
    >
      <View
        testID="podcast-live-caption-control"
        pointerEvents="none"
        style={[STYLE_PLAYER_SPEED_OPTION, styles.outline]}
      />
      {showStepper ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("podcast:player.adjustment.decreaseOffset")}
          accessibilityState={{ disabled: !canDecrease }}
          disabled={!canDecrease}
          onPress={onDecrease}
          style={styles.stepButton}
        >
          <Minus
            size={15}
            color={canDecrease ? colors.text.primary : colors.text.muted}
          />
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(
          showStepper
            ? "podcast:player.liveCaptions.turnOff"
            : enabled
              ? "podcast:player.liveCaptions.adjustOffset"
              : "podcast:player.liveCaptions.label",
        )}
        accessibilityHint={unavailable ? unavailableMessage : undefined}
        accessibilityState={{
          selected: enabled,
          expanded: showStepper,
          disabled: unavailable,
          busy: connecting,
        }}
        accessibilityValue={
          showStepper
            ? {
                text: t("podcast:player.adjustment.currentLead", {
                  offset: timingLabel,
                }),
              }
            : undefined
        }
        onPress={onPress}
        style={styles.centerButton}
      >
        <View
          testID="podcast-live-caption-action-icon-slot"
          style={styles.iconSlot}
        >
          {showStepper ? (
            <Square
              testID="podcast-live-caption-stop-icon"
              size={14}
              color={colors.text.primary}
              fill={colors.text.primary}
            />
          ) : connecting ? (
            <ActivityIndicator size="small" color={colors.text.primary} />
          ) : (
            <View style={[styles.glyph, enabled && styles.glyphEnabled]}>
              <View
                style={[
                  styles.glyphLine,
                  styles.glyphLineLong,
                  enabled && styles.glyphLineEnabled,
                ]}
              />
              <View
                style={[styles.glyphLine, enabled && styles.glyphLineEnabled]}
              />
            </View>
          )}
        </View>
        <Text
          className="font-mono font-bold"
          style={styles.label}
          maxFontSizeMultiplier={1.7}
          numberOfLines={1}
        >
          {showStepper ? timingLabel : t("podcast:player.liveCaptions.label")}
        </Text>
      </Pressable>
      {showStepper ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("podcast:player.adjustment.increaseOffset")}
          accessibilityState={{ disabled: !canIncrease }}
          disabled={!canIncrease}
          onPress={onIncrease}
          style={styles.stepButton}
        >
          <Plus
            size={15}
            color={canIncrease ? colors.text.primary : colors.text.muted}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

const controlStyles = createThemedStyles(({ colors }) => ({
  outline: { ...PODCAST_ACTION_OUTLINE, backgroundColor: "transparent" },
  shell: {
    height: PODCAST_ACTION_TARGET,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 0,
    flexShrink: 0,
  },
  collapsed: {
    minWidth: PODCAST_ACTION_MIN_WIDTH,
  },
  expanded: {
    minWidth: 154,
    paddingHorizontal: 3,
  },
  centerButton: {
    minHeight: PODCAST_ACTION_TARGET,
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 8,
    borderRadius: 999,
  },
  stepButton: {
    width: PODCAST_ACTION_TARGET,
    height: PODCAST_ACTION_TARGET,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
  },
  iconSlot: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  glyph: {
    width: 18,
    height: 14,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.text.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  glyphEnabled: {
    borderColor: colors.action.primaryBg,
    backgroundColor: colors.action.primaryBg,
  },
  glyphLine: {
    width: 7,
    height: 1.5,
    borderRadius: 999,
    backgroundColor: colors.text.muted,
  },
  glyphLineLong: {
    width: 10,
    marginBottom: 2,
  },
  glyphLineEnabled: {
    backgroundColor: colors.action.primaryFg,
  },
  label: {
    fontSize: 11,
    color: colors.text.primary,
  },
}));
