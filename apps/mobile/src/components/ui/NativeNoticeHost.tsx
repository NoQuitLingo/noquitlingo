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

import { floatingGlassSurfaceStyle } from "../../styles/surfaces";
import { colorTokens, radiusTokens } from "../../styles/tokens";
import {
  dismissNativeNotice,
  getActiveNativeNotice,
  subscribeToNativeNotices,
  type NativeNoticeRequest,
} from "./nativeNotice";

export function NativeNoticeCard({
  notice,
  onPress,
}: {
  notice: NativeNoticeRequest;
  onPress?: () => void;
}) {
  return (
    <Pressable
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      onPress={onPress}
      style={styles.notice}
      testID="native-notice"
    >
      <View
        style={[styles.indicator, indicatorStyles[notice.tone]]}
        testID="native-notice-indicator"
      />
      <View style={styles.copy}>
        {notice.title ? <Text style={styles.title}>{notice.title}</Text> : null}
        <Text style={styles.message}>{notice.message}</Text>
      </View>
    </Pressable>
  );
}

export function NativeNoticeHost() {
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
      style={[styles.root, { top: Math.max(insets.top + 12, 20) }]}
      testID="native-notice-root"
    >
      <NativeNoticeCard
        notice={notice}
        onPress={() => dismissNativeNotice(notice.id)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    left: 16,
    position: "absolute",
    right: 16,
    zIndex: 1000,
  },
  notice: {
    ...floatingGlassSurfaceStyle,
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
    color: colorTokens.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  message: {
    color: colorTokens.text.secondary,
    fontSize: 13,
    lineHeight: 18,
  },
});

const indicatorStyles = StyleSheet.create({
  info: {
    backgroundColor: colorTokens.status.info,
  },
  success: {
    backgroundColor: colorTokens.status.success,
  },
  warning: {
    backgroundColor: colorTokens.action.secondaryBg,
  },
});
