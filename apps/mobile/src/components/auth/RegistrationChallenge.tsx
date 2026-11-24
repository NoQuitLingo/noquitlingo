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
  const [layout, setLayout] = useState<{
    url: string;
    size: TurnstileSize;
  } | null>(null);
  const activeDocument = useRef<string | null>(null);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
  const size = layout?.url === url ? layout.size : "compact";
  useEffect(() => {
    if (!url && security.ready) security.failure();
  }, [url, security.ready, security.failure]);
  useEffect(() => {
    activeDocument.current = ready ? url : null;
    onToken(null);
    setFailed(false);
    return () => {
      activeDocument.current = null;
      onToken(null);
    };
  }, [onToken, url, ready]);
  return (
    <View className="mt-4">
      <Text className="text-text-secondary text-center mb-2">
        {t("auth:register.botCheck.label")}
      </Text>
      {url && ready ? (
        <WebView
          key={url}
          source={{ uri: url }}
          containerStyle={[styles.frame, { height: TURNSTILE_HEIGHT[size] }]}
          style={styles.webView}
          originWhitelist={[
            new URL(url).origin,
            "https://challenges.cloudflare.com",
            "about:srcdoc",
          ]}
          javaScriptEnabled
          domStorageEnabled
          mixedContentMode="never"
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(request) => {
            if (isRegistrationChallengeDocument(request.url, url)) return true;
            if (request.isTopFrame === false) {
              if (request.url === "about:blank") return true;
              if (request.url === "about:srcdoc") {
                // Turnstile needs this child frame. The iOS event exposes its target.
                return (
                  "hasTargetFrame" in request && request.hasTargetFrame === true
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
              activeDocument.current !== url ||
              !isRegistrationChallengeMessageSource(event.nativeEvent.url, url)
            )
              return;
            const result = parseRegistrationChallengeMessage(
              event.nativeEvent.data,
              requestId,
            );
            if (!result) return;
            if (result.status === "layout") {
              onToken(null); // The new layout replaces the widget and its proof.
              setLayout({ url, size: result.size });
              return;
            }
            onToken(result.status === "token" ? result.token : null);
            setFailed(result.status !== "token");
            if (result.status !== "token") security.failure();
          }}
          onError={() => {
            if (activeDocument.current !== url) return;
            onToken(null);
            setFailed(true);
            security.failure();
          }}
          onHttpError={() => {
            if (activeDocument.current !== url) return;
            onToken(null);
            setFailed(true);
            security.failure();
          }}
        />
      ) : null}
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
      {security.loading ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-text-muted text-center"
        >
          {t("common:status.loading")}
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
  frame: { flex: 0 },
  webView: { backgroundColor: "transparent" },
});
