import { useEffect, useState, useSyncExternalStore } from "react";
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AppStateStatus,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isMessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { radiusTokens } from "../../styles/tokens";
import {
  dismissNativeNotice,
  getActiveNativeNotice,
  subscribeToNativeNotices,
  type NativeNoticeRequest,
} from "./nativeNotice";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

export function NativeNoticeCard({
  notice,
  onPress,
}: {
  notice: NativeNoticeRequest;
  onPress?: () => void;
}) {
  const { formatMessage } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const themedIndicatorStyles = useThemedStyles(indicatorStyles);
  return (
    <Pressable
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      onPress={onPress}
      style={themedStyles.notice}
      testID="native-notice"
    >
      <View
        style={[themedStyles.indicator, themedIndicatorStyles[notice.tone]]}
        testID="native-notice-indicator"
      />
      <View style={themedStyles.copy}>
        {notice.title ? (
          <Text style={themedStyles.title}>
            {isMessageDescriptor(notice.title)
              ? formatMessage(notice.title)
              : notice.title}
          </Text>
        ) : null}
        <Text style={themedStyles.message}>
          {isMessageDescriptor(notice.message)
            ? formatMessage(notice.message)
            : notice.message}
        </Text>
      </View>
    </Pressable>
  );
}

export function NativeNoticeHost() {
  const themedStyles = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  const notice = useSyncExternalStore(
    subscribeToNativeNotices,
    getActiveNativeNotice,
    getActiveNativeNotice,
  );
  const [appState, setAppState] = useState<AppStateStatus>(() => {
    const currentState = AppState.currentState;
    return currentState && currentState !== "unknown" ? currentState : "active";
  });

  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!notice || appState !== "active") return;
    const timeout = setTimeout(
      () => dismissNativeNotice(notice.id),
      notice.durationMs,
    );
    return () => clearTimeout(timeout);
  }, [appState, notice]);

  if (!notice || appState !== "active") return null;

  return (
    <View
      pointerEvents="box-none"
      style={[themedStyles.root, { top: Math.max(insets.top + 12, 20) }]}
      testID="native-notice-root"
    >
      <NativeNoticeCard
        notice={notice}
        onPress={() => dismissNativeNotice(notice.id)}
      />
    </View>
  );
}

const styles = createThemedStyles(({ colors, floatingGlassSurface }) => ({
  root: {
    alignItems: "center",
    left: 16,
    position: "absolute",
    right: 16,
    zIndex: 1000,
  },
  notice: {
    ...floatingGlassSurface,
    alignItems: "center",
    borderCurve: "continuous",
    borderRadius: radiusTokens.lg,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    maxWidth: 520,
    paddingHorizontal: 16,
    paddingVertical: 13,
    width: "100%",
  },
  indicator: {
    borderRadius: 999,
    height: 8,
    width: 8,
  },
  copy: {
    flex: 1,
    gap: 3,
  },
  title: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  message: {
    color: colors.text.secondary,
    fontSize: 13,
    lineHeight: 18,
  },
}));

const indicatorStyles = createThemedStyles(({ colors }) => ({
  info: {
    backgroundColor: colors.status.info,
  },
  success: {
    backgroundColor: colors.status.success,
  },
  warning: {
    backgroundColor: colors.action.secondaryBg,
  },
}));
