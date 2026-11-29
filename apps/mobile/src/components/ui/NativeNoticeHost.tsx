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
import { AlertTriangle, Check, Info, X } from "lucide-react-native";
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
  type NativeNoticeOptions,
  type NativeNoticeRequest,
} from "./nativeNotice";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import { StyledPressable } from "./StyledPressable";

export function NativeNoticeCard({
  notice,
  onPress,
  onDismiss,
}: {
  notice: NativeNoticeOptions & { id?: number };
  onPress?: () => void;
  onDismiss?: () => void;
}) {
  const { formatMessage, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const themedIndicatorStyles = useThemedStyles(indicatorStyles);
  const tone = notice.tone ?? "info";
  const isCompact = Boolean(onPress) && !notice.title && !notice.action;
  const indicatorColor = themedIndicatorStyles[tone].color;
  const Icon =
    tone === "success" ? Check : tone === "warning" ? AlertTriangle : Info;
  const content = (
    <>
      {notice.showIcon !== false ? (
        <View
          style={
            isCompact
              ? [
                  themedStyles.compactIndicator,
                  tone === "success"
                    ? themedStyles.successBadge
                    : { backgroundColor: indicatorColor },
                ]
              : themedStyles.indicator
          }
          testID="native-notice-indicator"
        >
          <Icon
            size={isCompact ? 14 : 18}
            strokeWidth={isCompact ? 2.4 : 1.8}
            color={
              isCompact ? themedStyles.inverseMessage.color : indicatorColor
            }
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
        </View>
      ) : null}
      <Text
        numberOfLines={notice.singleLine ? 1 : undefined}
        style={[
          themedStyles.message,
          isCompact || notice.action ? themedStyles.inverseMessage : null,
        ]}
      >
        {notice.title ? (
          <>
            <Text style={themedStyles.title}>
              {isMessageDescriptor(notice.title)
                ? formatMessage(notice.title)
                : notice.title}
            </Text>
            {" · "}
          </>
        ) : null}
        <Text>
          {isMessageDescriptor(notice.message)
            ? formatMessage(notice.message)
            : notice.message}
        </Text>
      </Text>
    </>
  );

  if (notice.action) {
    return (
      <View
        accessibilityLiveRegion="polite"
        style={[
          themedStyles.notice,
          themedStyles.actionableNotice,
          notice.showCloseButton === false
            ? themedStyles.withoutCloseButton
            : null,
        ]}
        testID="native-notice"
      >
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={
            isMessageDescriptor(notice.action.label)
              ? formatMessage(notice.action.label)
              : notice.action.label
          }
          hitSlop={12}
          onPress={onPress ?? notice.action.onPress}
          style={({ pressed }) => [
            themedStyles.actionContent,
            pressed ? themedStyles.pressed : null,
          ]}
        >
          {content}
        </StyledPressable>
        {notice.showCloseButton !== false ? (
          <StyledPressable
            accessibilityRole="button"
            accessibilityLabel={t("common:a11y.dismissNotification")}
            onPress={onDismiss}
            style={({ pressed }) => [
              themedStyles.dismissButton,
              pressed ? themedStyles.pressed : null,
            ]}
          >
            <X size={16} color={themedStyles.dismissIcon.color} />
          </StyledPressable>
        ) : null}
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
      style={[
        themedStyles.notice,
        isCompact ? themedStyles.compactNotice : null,
        isCompact && notice.layout === "wide"
          ? themedStyles.wideCompactNotice
          : null,
      ]}
      testID="native-notice"
    >
      {content}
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
  // Recovery feedback must not block ordinary queued feedback.
  const notice = queuedNotice ?? fallbackNotice;
  const dismissNotice = useCallback(
    (id: number) => {
      if (id === fallbackNotice?.id) onDismissFallback?.();
      else dismissNativeNotice(id);
    },
    [fallbackNotice?.id, onDismissFallback],
  );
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
      notice.durationMs <= 0 ||
      appState !== "active" ||
      screenReaderEnabled
    )
      return;
    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const schedule = (duration: number) => {
      if (!cancelled)
        timeout = setTimeout(
          () => dismissNotice(notice.id),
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
  }, [appState, dismissNotice, notice, screenReaderEnabled]);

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
  const fromBottom = presentedNotice?.placement === "bottom";
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * (fromBottom ? 6 : -6) }],
  }));

  if (!presentedNotice || appState !== "active") return null;
  const horizontalInset =
    presentedNotice.layout === "wide"
      ? Math.max(8, insets.left, insets.right)
      : 16;
  const dismiss = () => dismissNotice(presentedNotice.id);

  return (
    <Animated.View
      collapsable={false}
      onLayout={active ? presentedNotice.onPresented : undefined}
      needsOffscreenAlphaCompositing
      pointerEvents={active ? "box-none" : "none"}
      style={[
        themedStyles.root,
        { left: horizontalInset, right: horizontalInset },
        animatedStyle,
        presentedNotice.placement === "bottom"
          ? { bottom: Math.max(insets.bottom + 16, bottomOffset) }
          : // Clear the shared 56pt header and leave an 8pt gap.
            { top: insets.top + 64 },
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

const styles = createThemedStyles(({ colors, shadows }) => ({
  root: {
    alignItems: "center",
    position: "absolute",
    zIndex: 1000,
  },
  notice: {
    ...shadows.soft,
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    alignItems: "flex-start",
    borderCurve: "continuous",
    borderRadius: radiusTokens.xxl,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    maxWidth: 390,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  compactNotice: {
    alignItems: "center",
    alignSelf: "center",
    backgroundColor: colors.surface.inverse,
    borderWidth: 0,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  wideCompactNotice: {
    paddingHorizontal: 14,
  },
  actionableNotice: {
    alignItems: "center",
    backgroundColor: colors.surface.inverse,
    borderWidth: 0,
    gap: 4,
    minHeight: 48,
    paddingEnd: 4,
    paddingStart: 16,
    paddingVertical: 0,
  },
  withoutCloseButton: {
    paddingEnd: 16,
  },
  actionContent: {
    alignItems: "center",
    flexShrink: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: 48,
    paddingVertical: 12,
  },
  pressed: {
    opacity: 0.7,
  },
  dismissButton: {
    alignItems: "center",
    justifyContent: "center",
    height: 44,
    width: 44,
  },
  dismissIcon: {
    color: colors.text.inverse,
  },
  indicator: {
    flexShrink: 0,
    paddingTop: 2,
    width: 18,
  },
  compactIndicator: {
    alignItems: "center",
    borderRadius: 999,
    flexShrink: 0,
    height: 20,
    justifyContent: "center",
    width: 20,
  },
  successBadge: {
    backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.16),
  },
  title: {
    fontWeight: "500",
  },
  message: {
    color: colors.text.primary,
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 22,
    minWidth: 0,
  },
  inverseMessage: {
    color: colors.text.inverse,
    lineHeight: 20,
  },
}));

const indicatorStyles = createThemedStyles(({ colors }) => ({
  info: {
    color: colors.status.info,
  },
  success: {
    color: colors.status.success,
  },
  warning: {
    color: colors.status.warning,
  },
}));
