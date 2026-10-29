import type { ReactNode, Ref } from "react";
import {
  Text,
  TouchableOpacity,
  ScrollView,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type ViewProps,
} from "react-native";
import Animated, { type AnimatedProps } from "react-native-reanimated";
import { ChevronDown, SkipBack, SkipForward } from "lucide-react-native";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import {
  useMobileTheme,
  createThemedStyles,
  useThemedStyles,
} from "../../theme";
import { getPodcastPlayerArtworkSize } from "./playerLayout";

// Shared presentation for normal listening, independent of Podcast stores/routes.
export function PodcastListenHeader({
  onCollapse,
  collapseLabel,
  status,
}: {
  onCollapse: () => void;
  collapseLabel: string;
  status: ReactNode;
}) {
  const { colors } = useMobileTheme();
  return (
    <View className="p-4 flex-row justify-between items-center">
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={collapseLabel}
        onPress={onCollapse}
        hitSlop={12}
      >
        <ChevronDown color={colors.text.primary} size={30} />
      </TouchableOpacity>
      {status}
      <View className="h-6 w-6" />
    </View>
  );
}
export function PodcastSkipButton({
  direction,
  label,
  onPress,
}: {
  direction: "back" | "forward";
  label: string;
  onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const s = useThemedStyles(styles);
  const Icon = direction === "back" ? SkipBack : SkipForward;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={s.skipButton}
    >
      <Icon color={colors.text.primary} size={32} />
    </TouchableOpacity>
  );
}
export function PodcastArtworkTitleStage({
  artwork,
  artworkRef,
  onArtworkLayout,
  artworkVisibilityStyle,
  artworkAspectRatio = 1,
  title,
  subtitle,
  onTitlePress,
  titleLabel,
}: {
  artwork: ReactNode;
  artworkRef?: Ref<View>;
  onArtworkLayout?: (event: LayoutChangeEvent) => void;
  artworkVisibilityStyle?: AnimatedProps<ViewProps>["style"];
  artworkAspectRatio?: number;
  title: string;
  subtitle: string;
  onTitlePress?: () => void;
  titleLabel?: string;
}) {
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const viewport = useWindowDimensions();
  const size = getPodcastPlayerArtworkSize(viewport);
  const safeArtworkAspectRatio =
    Number.isFinite(artworkAspectRatio) && artworkAspectRatio > 0
      ? artworkAspectRatio
      : 1;
  const artworkDimensions =
    safeArtworkAspectRatio <= 1
      ? { height: size, width: size * safeArtworkAspectRatio }
      : { height: size / safeArtworkAspectRatio, width: size };
  const identity = (
    <>
      <Text
        className="text-text-primary text-2xl font-bold font-serif text-center mb-2"
        numberOfLines={3}
      >
        {title}
      </Text>
      <Text
        className="text-text-secondary text-sm text-center"
        numberOfLines={1}
      >
        {subtitle}
      </Text>
    </>
  );
  return (
    <>
      <Animated.View
        ref={artworkRef}
        onLayout={onArtworkLayout}
        collapsable={false}
        testID="normal-player-artwork"
        className="rounded-2xl bg-surface-card border border-border-default shadow-xl mb-8 overflow-hidden"
        style={[
          STYLE_BORDER_DEFAULT,
          artworkDimensions,
          artworkVisibilityStyle,
        ]}
      >
        {artwork}
      </Animated.View>
      {onTitlePress ? (
        <TouchableOpacity
          className="w-full mb-8"
          onPress={onTitlePress}
          accessibilityRole="button"
          accessibilityLabel={titleLabel}
        >
          {identity}
        </TouchableOpacity>
      ) : (
        <View className="w-full mb-8">{identity}</View>
      )}
    </>
  );
}
export function PodcastPlaybackTransport({
  children,
}: {
  children: ReactNode;
}) {
  const s = useThemedStyles(styles);
  return <View style={s.transport}>{children}</View>;
}
export function PodcastListenBody({
  stage,
  actions,
  progress,
  transport,
  liveCaptionsVisible = false,
}: {
  stage: ReactNode;
  actions: ReactNode;
  progress: ReactNode;
  transport: ReactNode;
  liveCaptionsVisible?: boolean;
}) {
  const s = useThemedStyles(styles);
  return (
    <View
      testID="normal-player-body"
      className={`flex-1 items-center px-8 ${liveCaptionsVisible ? "justify-start pb-2" : "justify-center"}`}
    >
      {stage}
      <View className="w-full mb-6">
        <ScrollView
          horizontal
          bounces={false}
          overScrollMode="never"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.actionRow}
          style={s.actionScroller}
        >
          {actions}
        </ScrollView>
      </View>
      {progress}
      <PodcastPlaybackTransport>{transport}</PodcastPlaybackTransport>
    </View>
  );
}
const styles = createThemedStyles(() => ({
  actionRow: { flexDirection: "row", gap: 6, paddingLeft: 1, paddingRight: 1 },
  actionScroller: { width: "100%", overflow: "hidden" },
  skipButton: {
    width: 56,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 28,
  },
  transport: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    columnGap: 40,
  },
}));
