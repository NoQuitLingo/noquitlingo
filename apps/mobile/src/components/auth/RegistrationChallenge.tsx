import { useEffect, useId, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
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

// Registering onOpenWindow makes WKWebView cancel targetless navigation natively.
const ignoreNewWindow = () => undefined;

export function RegistrationChallenge({
  settings,
  attempt,
  origin,
  onToken,
  pauseSeconds = 0,
}: {
  settings: RegistrationStatus;
  attempt: number;
  origin?: string;
  onToken: (token: string | null) => void;
  pauseSeconds?: number;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const id = useId();
  const security = useSecurityRetry(id, attempt, origin);
  const ready = security.ready && pauseSeconds === 0;
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [measuredSize, setMeasuredSize] = useState<TurnstileSize | null>(null);
  const [layout, setLayout] = useState<{
    url: string;
    measuredSize: TurnstileSize | null;
    size: TurnstileSize;
  } | null>(null);
  const activeDocument = useRef<string | null>(null);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
  const frameUrl = ready && measuredSize !== null ? url : null;
  const showSlot = Boolean(
    url && pauseSeconds === 0 && (security.loading || ready),
  );
  const retrySeconds = security.retrySeconds;
  const showFailure = failed || !url || security.failed;
  const canRetry = showFailure && retrySeconds === 0 && !security.loading;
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
    if (!url && security.ready) security.failure();
  }, [url, security.ready, security.failure]);
  useEffect(() => {
    activeDocument.current = frameUrl;
    onToken(null);
    setFailed(false);
    return () => {
      activeDocument.current = null;
      onToken(null);
    };
  }, [onToken, frameUrl]);
  const renderLoading = () => (
    <View style={styles.loading} pointerEvents="none">
      <Text
        accessibilityLiveRegion="polite"
        className="text-text-muted text-center"
      >
        {t("common:status.loading")}
      </Text>
    </View>
  );
  return (
    <View className="mt-4">
      {showSlot ? (
        <Text className="text-text-secondary text-center mb-2">
          {t("auth:register.botCheck.label")}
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
            startInLoadingState
            renderLoading={renderLoading}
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
              onToken(result.status === "token" ? result.token : null);
              setFailed(result.status !== "token");
              if (result.status !== "token") security.failure();
            }}
            onError={() => {
              if (activeDocument.current !== frameUrl) return;
              onToken(null);
              setFailed(true);
              security.failure();
            }}
            onHttpError={() => {
              if (activeDocument.current !== frameUrl) return;
              onToken(null);
              setFailed(true);
              security.failure();
            }}
          />
        ) : showSlot ? (
          renderLoading()
        ) : null}
      </View>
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
                    onPress={() => {
                      onToken(null);
                      setRetry((value) => value + 1);
                      security.retry();
                    }}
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
