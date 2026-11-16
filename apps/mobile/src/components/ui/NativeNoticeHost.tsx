import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  AccessibilityInfo,
  AppState,
  Platform,
  Pressable,
  Text,
  View,
  type AppStateStatus,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isMessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { X } from "lucide-react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { radiusTokens, rgbaToken } from "../../styles/tokens";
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
  onDismiss,
}: {
  notice: NativeNoticeRequest;
  onPress?: () => void;
  onDismiss?: () => void;
}) {
  const { formatMessage, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const themedIndicatorStyles = useThemedStyles(indicatorStyles);
  const content = (
    <>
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
    </>
  );

  if (notice.action) {
    return (
      <View
        accessibilityLiveRegion="polite"
        style={[themedStyles.notice, themedStyles.actionableNotice]}
        testID="native-notice"
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            isMessageDescriptor(notice.action.label)
              ? formatMessage(notice.action.label)
              : notice.action.label
          }
          hitSlop={12}
          onPress={onPress ?? notice.action.onPress}
          style={themedStyles.actionContent}
        >
          {content}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("common:a11y.dismissNotification")}
          hitSlop={14}
          onPress={onDismiss}
        >
          <X size={16} color={themedStyles.message.color} />
        </Pressable>
      </View>
    );
  }

  return (
    <Pressable
      accessibilityLiveRegion="polite"
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityHint={
        onPress ? t("common:a11y.dismissNotification") : undefined
      }
      onPress={onPress}
      style={themedStyles.notice}
      testID="native-notice"
    >
      {content}
      {onPress ? (
        <X
          size={16}
          color={themedStyles.message.color}
          accessibilityElementsHidden
        />
      ) : null}
    </Pressable>
  );
}

export function NativeNoticeHost({
  bottomOffset = 16,
  fallbackNotice = null,
  onDismissFallback,
}: {
  bottomOffset?: number;
  fallbackNotice?: NativeNoticeRequest | null;
  onDismissFallback?: () => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  const queuedNotice = useSyncExternalStore(
    subscribeToNativeNotices,
    getActiveNativeNotice,
    getActiveNativeNotice,
  );
  // A persistent recovery action must not block ordinary queued feedback.
  const notice = queuedNotice ?? fallbackNotice;
  const [appState, setAppState] = useState<AppStateStatus>(() => {
    const currentState = AppState.currentState;
    return currentState && currentState !== "unknown" ? currentState : "active";
  });

  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);

  const [screenReaderEnabled, setScreenReaderEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled()
      .then((enabled) => {
        if (active) setScreenReaderEnabled(enabled);
      })
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener(
      "screenReaderChanged",
      setScreenReaderEnabled,
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (
      !notice ||
      notice.action ||
      appState !== "active" ||
      screenReaderEnabled
    )
      return;
    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const schedule = (duration: number) => {
      if (!cancelled)
        timeout = setTimeout(
          () => dismissNativeNotice(notice.id),
          Math.max(notice.durationMs, duration),
        );
    };
    if (Platform.OS === "android") {
      void AccessibilityInfo.getRecommendedTimeoutMillis(
        notice.durationMs,
      ).then(schedule, () => schedule(notice.durationMs));
    } else schedule(notice.durationMs);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [appState, notice, screenReaderEnabled]);

  // Retain the complete card through the fade instead of tearing down its
  // children while a native layout exit is still running.
  const [presentedNotice, setPresentedNotice] = useState(notice);
  const progress = useSharedValue(0);
  const clearPresentedNotice = useCallback((id: number) => {
    setPresentedNotice((current) => (current?.id === id ? null : current));
  }, []);
  const active = Boolean(notice && notice.id === presentedNotice?.id);
  useEffect(() => {
    if (!presentedNotice) {
      progress.value = 0;
      if (notice) setPresentedNotice(notice);
      return;
    }
    const id = presentedNotice.id;
    progress.value = withTiming(
      active ? 1 : 0,
      {
        duration: active ? 160 : 120,
        easing: Easing.out(Easing.cubic),
        reduceMotion: ReduceMotion.System,
      },
      (finished) => {
        if (finished && !active) scheduleOnRN(clearPresentedNotice, id);
      },
    );
    return () => cancelAnimation(progress);
  }, [active, clearPresentedNotice, notice, presentedNotice, progress]);
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 6 }],
  }));

  if (!presentedNotice || appState !== "active") return null;
  const dismiss = () => {
    if (presentedNotice.id === fallbackNotice?.id) onDismissFallback?.();
    else dismissNativeNotice(presentedNotice.id);
  };

  return (
    <Animated.View
      collapsable={false}
      needsOffscreenAlphaCompositing
      pointerEvents={active ? "box-none" : "none"}
      style={[
        themedStyles.root,
        animatedStyle,
        presentedNotice.placement === "bottom"
          ? { bottom: Math.max(insets.bottom + 16, bottomOffset) }
          : { top: Math.max(insets.top + 12, 20) },
      ]}
      testID="native-notice-root"
    >
      <NativeNoticeCard
        notice={presentedNotice}
        onPress={() => {
          presentedNotice.action?.onPress();
          dismiss();
        }}
        onDismiss={dismiss}
      />
    </Animated.View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  root: {
    alignItems: "center",
    left: 16,
    position: "absolute",
    right: 16,
    zIndex: 1000,
  },
  notice: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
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
  actionableNotice: {
    // Keep the theme surface, but don't let underlying headings show through.
    backgroundColor: colors.surface.card,
  },
  actionContent: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 12,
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
