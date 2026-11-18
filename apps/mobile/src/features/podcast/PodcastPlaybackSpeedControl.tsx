import { playMobileHaptic } from "../../lib/mobileHaptics";
import { Text, TouchableOpacity, View } from "react-native";
import { Gauge, Minus, Plus } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import {
  createThemedStyles,
  useMobileTheme,
  useThemedStyles,
} from "../../theme";

// Presentation only. The caller owns the rate and the shared auto-fold timer.
export function PodcastPlaybackSpeedControl({
  expanded,
  rateLabel,
  canDecrease,
  canIncrease,
  onExpand,
  onCollapse,
  onDecrease,
  onIncrease,
}: {
  expanded: boolean;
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
  return expanded ? (
    <View
      testID="playback-speed-inline-control"
      style={[s.row, s.expanded, STYLE_PLAYER_SPEED_OPTION]}
    >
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
        hitSlop={4}
        style={s.step}
      >
        <Minus
          size={15}
          color={canDecrease ? colors.text.primary : colors.text.muted}
        />
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={t("podcast:player.collapseSpeed")}
        onPress={onCollapse}
        hitSlop={4}
        style={s.center}
      >
        <View style={s.icon}>
          <Gauge size={18} color={colors.text.muted} />
        </View>
        <Text className="font-mono" style={s.label}>
          {t("podcast:player.speedWithRate", { rate: rateLabel })}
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
        hitSlop={4}
        style={s.step}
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
      accessibilityState={{ expanded: false }}
      onPress={onExpand}
      style={[s.row, s.folded, STYLE_PLAYER_SPEED_OPTION]}
    >
      <View style={s.icon}>
        <Gauge size={18} color={colors.text.muted} />
      </View>
      <Text className="font-mono" style={s.label} numberOfLines={1}>
        {t("podcast:player.speed")}
      </Text>
    </TouchableOpacity>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  row: {
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 0,
    flexShrink: 0,
  },
  expanded: { minWidth: 154, paddingHorizontal: 3 },
  folded: { minWidth: 92, paddingHorizontal: 8, gap: 4 },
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
  icon: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontSize: 11, fontWeight: "700", color: colors.text.primary },
}));
