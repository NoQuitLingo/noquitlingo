import { playMobileHaptic } from "../../lib/mobileHaptics";
import { TouchableOpacity, View } from "react-native";
import { LayoutText as Text } from "../../components/ui/ChromeText";
import { Minus, Plus } from "lucide-react-native";
import { PodcastSpeedIcon } from "./PodcastControlIcons";
import {
  PODCAST_ACTION_MIN_WIDTH,
  PODCAST_ACTION_OUTLINE,
  PODCAST_ACTION_TARGET,
} from "./playerLayout";
import { useI18n } from "@noquitlingo/i18n/react";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import {
  createThemedStyles,
  useMobileTheme,
  useThemedStyles,
} from "../../theme";

const pillHeight = 44;
const toolbarTarget = 48;

// Presentation only. The caller owns the rate and the shared auto-fold timer.
export function PodcastPlaybackSpeedControl({
  expanded,
  compact = false,
  rateOnly = false,
  inActionRail = false,
  disabled = false,
  rate = 1,
  rateLabel,
  canDecrease,
  canIncrease,
  onExpand,
  onCollapse,
  onDecrease,
  onIncrease,
}: {
  expanded: boolean;
  compact?: boolean;
  rateOnly?: boolean;
  inActionRail?: boolean;
  disabled?: boolean;
  rate?: number;
  rateLabel: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onExpand: () => void;
  onCollapse: () => void;
  onDecrease: () => void;
  onIncrease: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const s = useThemedStyles(styles);
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const pill = [s.pill, STYLE_PLAYER_SPEED_OPTION];
  const railOutline = inActionRail ? (
    <View pointerEvents="none" style={[pill, PODCAST_ACTION_OUTLINE]} />
  ) : null;
  const target = inActionRail ? s.railTarget : compact ? s.compactTarget : null;
  const stepStyle = [s.step, target];
  return expanded ? (
    <View
      testID="playback-speed-inline-control"
      style={[
        s.row,
        s.expanded,
        inActionRail ? s.railHeight : compact ? s.compactExpanded : pill,
      ]}
    >
      {railOutline ??
        (compact ? (
          <View pointerEvents="none" style={[pill, s.toolbarPill]} />
        ) : null)}
      <TouchableOpacity
        testID="playback-speed-inline-decrease"
        accessibilityRole="button"
        accessibilityLabel={t("podcast:player.decreaseSpeed")}
        accessibilityState={{ disabled: !canDecrease }}
        disabled={!canDecrease}
        onPress={() => {
          if (!canDecrease) return;
          onDecrease();
          playMobileHaptic("selection");
        }}
        hitSlop={target ? 0 : 4}
        style={stepStyle}
      >
        <Minus
          size={15}
          color={canDecrease ? colors.text.primary : colors.text.muted}
        />
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={t("podcast:player.collapseSpeed")}
        accessibilityState={{ expanded: true }}
        accessibilityValue={{ text: rateLabel }}
        onPress={onCollapse}
        hitSlop={target ? 0 : 4}
        style={[s.center, target, compact && s.compactCenter]}
      >
        <View style={s.icon}>
          <PodcastSpeedIcon rate={rate} />
        </View>
        <Text
          className="font-mono"
          style={s.label}
          maxFontSizeMultiplier={1.7}
          numberOfLines={1}
        >
          {compact || rateOnly
            ? rateLabel
            : t("podcast:player.speedWithRate", { rate: rateLabel })}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        testID="playback-speed-inline-increase"
        accessibilityRole="button"
        accessibilityLabel={t("podcast:player.increaseSpeed")}
        accessibilityState={{ disabled: !canIncrease }}
        disabled={!canIncrease}
        onPress={() => {
          if (!canIncrease) return;
          onIncrease();
          playMobileHaptic("selection");
        }}
        hitSlop={target ? 0 : 4}
        style={stepStyle}
      >
        <Plus
          size={15}
          color={canIncrease ? colors.text.primary : colors.text.muted}
        />
      </TouchableOpacity>
    </View>
  ) : (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={t("podcast:player.playbackSpeed", {
        rate: rateLabel,
      })}
      accessibilityState={{ expanded: false, disabled }}
      disabled={disabled}
      onPress={onExpand}
      style={
        inActionRail
          ? [s.row, s.folded, s.railHeight, disabled && s.disabled]
          : compact
            ? [s.iconButton, disabled && s.disabled]
            : [s.row, s.folded, pill]
      }
    >
      {railOutline}
      <View style={s.icon}>
        <PodcastSpeedIcon rate={rate} />
      </View>
      {!compact && (
        <Text
          className="font-mono"
          style={s.label}
          maxFontSizeMultiplier={1.7}
          numberOfLines={1}
        >
          {inActionRail ? rateLabel : t("podcast:player.speed")}
        </Text>
      )}
    </TouchableOpacity>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  pill: { height: pillHeight, borderRadius: pillHeight / 2, borderWidth: 1 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 0,
    flexShrink: 0,
  },
  expanded: { minWidth: 154, paddingHorizontal: 3 },
  folded: { minWidth: PODCAST_ACTION_MIN_WIDTH, paddingHorizontal: 8, gap: 4 },
  step: {
    height: 36,
    minWidth: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  center: {
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 4,
  },
  iconButton: {
    width: toolbarTarget,
    height: toolbarTarget,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  disabled: { opacity: 0.48 },
  railHeight: { height: PODCAST_ACTION_TARGET },
  compactExpanded: { height: toolbarTarget, paddingHorizontal: 1 },
  toolbarPill: {
    position: "absolute",
    left: 0,
    right: 0,
    top: (toolbarTarget - pillHeight) / 2,
  },
  railTarget: {
    minWidth: PODCAST_ACTION_TARGET,
    height: PODCAST_ACTION_TARGET,
  },
  compactTarget: { minWidth: toolbarTarget, height: toolbarTarget },
  compactCenter: { paddingHorizontal: 2 },
  icon: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontSize: 11, fontWeight: "700", color: colors.text.primary },
}));
