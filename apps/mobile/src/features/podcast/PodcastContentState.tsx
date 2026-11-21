import type { LucideIcon } from "lucide-react-native";
import { ActivityIndicator, I18nManager, Text, View } from "react-native";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

type PodcastContentStateProps = {
  message: string;
  detail?: string;
} & ({ kind: "loading"; Icon?: never } | { kind: "missing"; Icon: LucideIcon });

export function PodcastContentState({
  message,
  detail,
  kind,
  Icon,
}: PodcastContentStateProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const loading = kind === "loading";

  return (
    <View
      accessible={loading || undefined}
      accessibilityLabel={loading ? message : undefined}
      accessibilityRole={loading ? "progressbar" : undefined}
      accessibilityState={loading ? { busy: true } : undefined}
      style={themedStyles.content}
    >
      <View style={themedStyles.iconSurface}>
        {Icon ? (
          <Icon size={28} strokeWidth={1.7} color={colors.text.secondary} />
        ) : (
          <ActivityIndicator accessible={false} color={colors.text.secondary} />
        )}
      </View>
      <Text style={loading ? themedStyles.detail : themedStyles.message}>
        {message}
      </Text>
      {detail ? <Text style={themedStyles.detail}>{detail}</Text> : null}
    </View>
  );
}

export function PodcastLoadFailure({
  Icon,
  message,
  onRetry,
  retryAccessibilityLabel,
  retrying,
}: {
  Icon: LucideIcon;
  message: string;
  onRetry: () => void;
  retryAccessibilityLabel: string;
  retrying: boolean;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);

  return (
    <View style={themedStyles.failureLayout}>
      <View>
        <View
          pointerEvents="none"
          style={[
            themedStyles.failureCard,
            themedStyles.failureBacking,
            I18nManager.isRTL && themedStyles.failureBackingRtl,
          ]}
        />
        <View style={[themedStyles.failureCard, themedStyles.failureFront]}>
          <Icon
            accessible={false}
            size={22}
            strokeWidth={1.7}
            color={colors.text.secondary}
          />
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            style={themedStyles.failureMessage}
          >
            {message}
          </Text>
        </View>
      </View>
      <View style={themedStyles.failureAction}>
        <RetryIconButton
          appearance="filled"
          accessibilityLabel={retryAccessibilityLabel}
          busy={retrying}
          onPress={onRetry}
        />
      </View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  content: {
    alignItems: "center",
    alignSelf: "center",
    gap: 12,
    maxWidth: 340,
    paddingHorizontal: 20,
    paddingVertical: 32,
    width: "100%",
  },
  iconSurface: {
    alignItems: "center",
    backgroundColor: colors.surface.subtle,
    borderRadius: 16,
    height: 52,
    justifyContent: "center",
    width: 52,
  },
  message: {
    color: colors.text.primary,
    fontSize: 16,
    fontWeight: "600",
    lineHeight: 23,
    textAlign: "center",
  },
  detail: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  failureLayout: {
    alignSelf: "center",
    marginBottom: 36,
    marginTop: 36,
    maxWidth: 360,
    paddingHorizontal: 14,
    paddingTop: 14,
    width: "100%",
  },
  failureCard: {
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: 1,
  },
  failureBacking: {
    backgroundColor: colors.surface.subtle,
    bottom: 0,
    end: 0,
    position: "absolute",
    start: 0,
    top: 0,
    transform: [
      { translateX: -4 },
      { translateY: 6 },
      { rotate: "-4deg" },
    ] as const,
  },
  failureBackingRtl: {
    transform: [
      { translateX: 4 },
      { translateY: 6 },
      { rotate: "4deg" },
    ] as const,
  },
  failureFront: {
    alignItems: "flex-start",
    backgroundColor: colors.surface.card,
    gap: 10,
    minHeight: 106,
    paddingHorizontal: 20,
    paddingVertical: 18,
  },
  failureMessage: {
    color: colors.text.primary,
    fontSize: 16,
    fontWeight: "600",
    lineHeight: 23,
    maxWidth: 252,
  },
  failureAction: {
    backgroundColor: colors.surface.canvas,
    borderRadius: 999,
    end: 0,
    padding: 4,
    position: "absolute",
    top: 0,
  },
}));
