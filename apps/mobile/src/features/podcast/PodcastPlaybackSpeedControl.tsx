import { playMobileHaptic } from "../../lib/mobileHaptics";
import { Text, TouchableOpacity, View } from "react-native";
import { Minus, Plus } from "lucide-react-native";
import { PodcastSpeedIcon } from "./PodcastControlIcons";
import { useI18n } from "@lumoralingo/i18n/react";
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
  dense = false,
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
  dense?: boolean;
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
  return expanded ? (
    <View
      testID="playback-speed-inline-control"
      style={[
        s.row,
        s.expanded,
        compact ? s.compactExpanded : pill,
        dense && s.dense,
      ]}
    >
      {compact && (
        // Paint the detail player's pill without clipping the taller touch targets.
        <View pointerEvents="none" style={[pill, s.toolbarPill]} />
      )}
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
        hitSlop={compact ? 0 : 4}
        style={[s.step, compact && s.compactStep]}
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
        hitSlop={compact ? 0 : 4}
        style={[s.center, compact && s.compactCenter]}
      >
        {!dense && (
          <View style={s.icon}>
            <PodcastSpeedIcon rate={rate} />
          </View>
        )}
        <Text className="font-mono" style={s.label} numberOfLines={1}>
          {compact || dense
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
        hitSlop={compact ? 0 : 4}
        style={[s.step, compact && s.compactStep]}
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
        compact
          ? [s.iconButton, disabled && s.disabled]
          : [s.row, s.folded, pill, dense && s.dense]
      }
    >
      <View style={s.icon}>
        <PodcastSpeedIcon rate={rate} />
      </View>
      {!compact && (
        <Text className="font-mono" style={s.label} numberOfLines={1}>
          {t("podcast:player.speed")}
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
  folded: { minWidth: 92, paddingHorizontal: 8, gap: 4 },
  dense: { minWidth: 44 },
  step: {
    height: 36,
    width: 36,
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
  compactExpanded: { height: toolbarTarget, paddingHorizontal: 1 },
  toolbarPill: {
    position: "absolute",
    left: 0,
    right: 0,
    top: (toolbarTarget - pillHeight) / 2,
  },
  compactStep: { width: toolbarTarget, height: toolbarTarget },
  compactCenter: {
    minWidth: toolbarTarget,
    height: toolbarTarget,
    paddingHorizontal: 2,
  },
  icon: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontSize: 11, fontWeight: "700", color: colors.text.primary },
}));
