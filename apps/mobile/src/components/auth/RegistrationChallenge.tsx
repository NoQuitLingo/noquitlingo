import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { WebView } from "react-native-webview";
import { useI18n } from "@noquitlingo/i18n/react";
import { useSecurityRetry } from "@noquitlingo/shared";
import {
  isRegistrationChallengeDocument,
  isRegistrationChallengeMessageSource,
  parseRegistrationChallengeMessage,
  registrationChallengeUrl,
  TURNSTILE_HEIGHT,
  TURNSTILE_NORMAL_WIDTH,
  type RegistrationStatus,
  type TurnstileSize,
} from "@noquitlingo/api";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { RetryIconButton } from "../ui/RetryIconButton";
import { dismissNativeNotice, showNativeNotice } from "../ui/nativeNotice";

// Registering onOpenWindow makes WKWebView cancel targetless navigation natively.
const ignoreNewWindow = () => undefined;

// Android WebViewClient: DNS lookup, connect, I/O and timeout. Never retry
// certificate errors, HTTP responses or rejected security checks here.
const transientLoadErrors = new Set([-2, -6, -7, -8]);

export function RegistrationChallenge({
  settings,
  attempt,
  origin,
  onToken,
  onCancelSend,
  onResendWait,
  preflightOnly = false,
  pauseSeconds = 0,
}: {
  settings: RegistrationStatus;
  attempt: number;
  origin?: string;
  onToken: (token: string | null) => void;
  onCancelSend?: () => void;
  /** Restore the previous code without discarding the resend deadline. */
  onResendWait?: (seconds: number) => void;
  /** Check the first-party retry deadline without opening the third-party widget. */
  preflightOnly?: boolean;
  pauseSeconds?: number;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const id = useId();
  const security = useSecurityRetry(id, attempt, origin);
  const ready = !preflightOnly && security.ready && pauseSeconds === 0;
  const [retry, setRetry] = useState(0);
  const [measuredSize, setMeasuredSize] = useState<TurnstileSize | null>(null);
  const [layout, setLayout] = useState<{
    url: string;
    measuredSize: TurnstileSize | null;
    size: TurnstileSize;
  } | null>(null);
  const activeDocument = useRef<string | null>(null);
  const retriedLoad = useRef(false);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
  const frameUrl = ready && measuredSize !== null ? url : null;
  const showSlot = Boolean(
    url && pauseSeconds === 0 && (security.loading || ready),
  );
  const retrySeconds = security.retrySeconds;
  const showFailure = !url || security.blocked !== null;
  const canRetry = showFailure && retrySeconds === 0 && !security.loading;
  // If a hidden preflight wait has already elapsed, Send code is the user's
  // retry. Don't make them tap again or restart a visible check on a timer.
  const wasPreflight = useRef(preflightOnly);
  useLayoutEffect(() => {
    const opening = wasPreflight.current && !preflightOnly;
    wasPreflight.current = preflightOnly;
    if (opening && security.blocked) security.retry();
  }, [preflightOnly, security.blocked, security.retry]);
  const retryLabel =
    retrySeconds > 0
      ? t("auth:verification.wait", { seconds: retrySeconds })
      : undefined;
  // Reserve from the actual form width, before starting the network load.
  const size =
    layout?.url === url && layout.measuredSize === measuredSize
      ? layout.size
      : (measuredSize ?? "normal");
  useEffect(() => {
    if (!url && ready) security.failure();
  }, [url, ready, security.failure]);
  useEffect(() => {
    activeDocument.current = frameUrl;
    onToken(null);
    return () => {
      activeDocument.current = null;
      onToken(null);
    };
  }, [onToken, frameUrl]);
  // Document load can finish before the hosted page has loaded the widget.
  // Stop timing as soon as it reports layout; never time a person's answer.
  const preparing = showSlot && (!frameUrl || layout?.url !== frameUrl);
  useEffect(() => {
    if (!preparing || !frameUrl) return;
    const timeout = setTimeout(() => {
      if (activeDocument.current !== frameUrl) return;
      activeDocument.current = null;
      security.failure();
    }, 25_000);
    return () => clearTimeout(timeout);
  }, [preparing, frameUrl, security.failure]);
  const failureMessage =
    layout?.url === url
      ? "auth:verification.securityFailed"
      : "auth:verification.securityUnavailable";
  // Forward a new or extended deadline, not each tick. The form outlives the
  // sheet and its WebView, including when the failure report is still pending.
  const previousWait = useRef(0);
  useLayoutEffect(() => {
    if (security.blocked && retrySeconds > previousWait.current)
      onResendWait?.(retrySeconds);
    previousWait.current = retrySeconds;
  }, [onResendWait, retrySeconds, security.blocked]);
  const notifyFailure =
    !!onCancelSend &&
    security.blocked === "failed" &&
    (!preflightOnly || !!onResendWait);
  useEffect(() => {
    if (!notifyFailure) return;
    const id = showNativeNotice({
      message: { id: failureMessage },
      tone: "warning",
    });
    return () => dismissNativeNotice(id);
  }, [notifyFailure, failureMessage]);
  if (preflightOnly) return null;
  const failDocument = () => {
    if (!frameUrl || activeDocument.current !== frameUrl) return;
    activeDocument.current = null;
    onToken(null);
    security.failure();
  };
  const retryCheck = () => {
    onToken(null);
    retriedLoad.current = false;
    setRetry((value) => value + 1);
    security.retry();
  };
  const cancelSend = onCancelSend ? (
    <Pressable
      accessibilityRole="button"
      className="min-h-11 min-w-11 items-center justify-center"
      onPress={() => {
        activeDocument.current = null;
        retriedLoad.current = false;
        setRetry((value) => value + 1);
        onCancelSend();
      }}
    >
      <Text className="font-semibold text-text-primary">
        {t("common:actions.cancel")}
      </Text>
    </Pressable>
  ) : null;
  if (onCancelSend && (showFailure || retryLabel)) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !canRetry }}
        disabled={!canRetry}
        onPress={retryCheck}
        className="min-h-12 items-center justify-center rounded-xl px-4 py-3"
        style={{
          backgroundColor: canRetry
            ? colors.action.primaryBg
            : colors.surface.subtle,
        }}
      >
        <Text
          className="text-center font-semibold"
          style={{
            color: canRetry ? colors.action.primaryFg : colors.text.secondary,
          }}
        >
          {retryLabel ?? t("auth:register.botCheck.retry")}
        </Text>
      </Pressable>
    );
  }
  return (
    <View className={onCancelSend ? "gap-2" : "mt-4"}>
      {showSlot ? (
        <Text className="text-text-secondary text-center mb-2">
          {t(
            onCancelSend
              ? "auth:verification.securityPrompt"
              : "auth:register.botCheck.label",
          )}
        </Text>
      ) : null}
      <View
        testID="registration-challenge-slot"
        style={{ height: showSlot ? TURNSTILE_HEIGHT[size] : 0 }}
        onLayout={({
          nativeEvent: {
            layout: { width },
          },
        }) => {
          if (width > 0)
            setMeasuredSize(
              width >= TURNSTILE_NORMAL_WIDTH ? "normal" : "compact",
            );
        }}
      >
        {frameUrl ? (
          <WebView
            key={frameUrl}
            source={{ uri: frameUrl }}
            style={styles.webView}
            scrollEnabled={false}
            originWhitelist={[
              new URL(frameUrl).origin,
              "https://challenges.cloudflare.com",
              "about:srcdoc",
            ]}
            javaScriptEnabled
            domStorageEnabled
            mixedContentMode="never"
            setSupportMultipleWindows={false}
            onOpenWindow={Platform.OS === "ios" ? ignoreNewWindow : undefined}
            onShouldStartLoadWithRequest={(request) => {
              if (isRegistrationChallengeDocument(request.url, frameUrl))
                return true;
              if (request.isTopFrame === false) {
                if (request.url === "about:blank") return true;
                if (request.url === "about:srcdoc") {
                  // iOS Fabric omits hasTargetFrame. With onOpenWindow set,
                  // only an existing frame reaches this navigation callback.
                  return "hasTargetFrame" in request
                    ? request.hasTargetFrame === true
                    : Platform.OS === "ios";
                }
                try {
                  return (
                    new URL(request.url).origin ===
                    "https://challenges.cloudflare.com"
                  );
                } catch {
                  return false;
                }
              }
              return false;
            }}
            onMessage={(event) => {
              if (
                activeDocument.current !== frameUrl ||
                !isRegistrationChallengeMessageSource(
                  event.nativeEvent.url,
                  frameUrl,
                )
              )
                return;
              const result = parseRegistrationChallengeMessage(
                event.nativeEvent.data,
                requestId,
              );
              if (!result) return;
              if (result.status === "layout") {
                onToken(null); // The new layout replaces the widget and its proof.
                setLayout({ url: frameUrl, measuredSize, size: result.size });
                return;
              }
              // Turnstile refreshes an expired proof or an unanswered prompt
              // in place. Revoke the proof without reporting a widget failure.
              if (result.status === "error") failDocument();
              else onToken(result.status === "token" ? result.token : null);
            }}
            onError={(event) => {
              if (activeDocument.current !== frameUrl) return;
              if (
                Platform.OS === "android" &&
                onCancelSend &&
                preparing &&
                !retriedLoad.current &&
                transientLoadErrors.has(event.nativeEvent.code)
              ) {
                // Only reload the public page, never a send or verification.
                activeDocument.current = null;
                retriedLoad.current = true;
                setRetry((value) => value + 1);
                return;
              }
              failDocument();
            }}
            onHttpError={failDocument}
          />
        ) : null}
        {preparing ? (
          <View style={styles.loading} pointerEvents="none">
            <ActivityIndicator
              accessibilityLabel={t("common:status.loading")}
              color={colors.text.secondary}
            />
          </View>
        ) : null}
      </View>
      {showSlot ? cancelSend : null}
      {/* The signup form owns feedback while its own submission wait is active. */}
      {pauseSeconds === 0 && (showFailure || retryLabel) ? (
        <View style={styles.recovery}>
          {showFailure ? (
            <>
              <Text
                accessibilityRole="alert"
                className="text-status-error-fg text-center"
                style={styles.recoveryCopy}
              >
                {t("auth:register.botCheck.error")}
              </Text>
              <View style={styles.recoveryAction}>
                {retryLabel ? (
                  <View
                    style={[
                      styles.countdownBadge,
                      { backgroundColor: colors.surface.subtle },
                    ]}
                  >
                    <Text
                      accessibilityLabel={retryLabel}
                      className="text-xs font-medium text-text-secondary tabular-nums"
                    >
                      {formatter.formatDuration(retrySeconds, {
                        unitDisplay: "narrow",
                      })}
                    </Text>
                  </View>
                ) : canRetry ? (
                  <RetryIconButton
                    accessibilityLabel={t("auth:register.botCheck.retry")}
                    onPress={retryCheck}
                  />
                ) : null}
              </View>
            </>
          ) : (
            <Text className="text-text-muted text-center tabular-nums">
              {retryLabel}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  recovery: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
    justifyContent: "center",
    minHeight: 44,
  },
  recoveryCopy: { flexShrink: 1 },
  recoveryAction: { alignItems: "center", minWidth: 56 },
  countdownBadge: {
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  loading: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  webView: { backgroundColor: "transparent" },
});
