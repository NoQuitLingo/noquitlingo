import { useEffect, useId, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSecurityRetry } from "@lumoralingo/shared";
import {
  isRegistrationChallengeDocument,
  isRegistrationChallengeMessageSource,
  parseRegistrationChallengeMessage,
  registrationChallengeUrl,
  TURNSTILE_HEIGHT,
  TURNSTILE_NORMAL_WIDTH,
  type RegistrationStatus,
  type TurnstileSize,
} from "@lumoralingo/api";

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
  const { t } = useI18n();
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
      <Text className="text-text-secondary text-center mb-2">
        {t("auth:register.botCheck.label")}
      </Text>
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
            onShouldStartLoadWithRequest={(request) => {
              if (isRegistrationChallengeDocument(request.url, frameUrl))
                return true;
              if (request.isTopFrame === false) {
                if (request.url === "about:blank") return true;
                if (request.url === "about:srcdoc") {
                  // Turnstile needs this child frame. The iOS event exposes its target.
                  return (
                    "hasTargetFrame" in request &&
                    request.hasTargetFrame === true
                  );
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
      {failed || !url || security.failed ? (
        <Text
          accessibilityRole="alert"
          className="text-action-destructive-bg text-center"
        >
          {t("auth:register.botCheck.error")}
        </Text>
      ) : null}
      {security.retrySeconds > 0 ? (
        <Text className="text-text-muted text-center">
          {t("auth:verification.wait", { seconds: security.retrySeconds })}
        </Text>
      ) : null}
      {failed || !url || security.failed ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{
            disabled:
              security.retrySeconds > 0 || security.loading || pauseSeconds > 0,
          }}
          disabled={
            security.retrySeconds > 0 || security.loading || pauseSeconds > 0
          }
          onPress={() => {
            onToken(null);
            setRetry((value) => value + 1);
            security.retry();
          }}
          className="items-center py-2"
        >
          <Text className="text-action-primary-bg">
            {t("auth:register.actions.retry")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  loading: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  webView: { backgroundColor: "transparent" },
});
