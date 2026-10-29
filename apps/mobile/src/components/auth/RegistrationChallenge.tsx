import { useEffect, useId, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  isRegistrationChallengeDocument,
  isRegistrationChallengeMessageSource,
  parseRegistrationChallengeMessage,
  registrationChallengeUrl,
  type RegistrationStatus,
} from "@lumoralingo/api";

export function RegistrationChallenge({
  settings,
  attempt,
  onToken,
}: {
  settings: RegistrationStatus;
  attempt: number;
  onToken: (token: string | null) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const activeDocument = useRef<string | null>(null);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
  useEffect(() => {
    activeDocument.current = url;
    onToken(null);
    setFailed(false);
    return () => {
      activeDocument.current = null;
      onToken(null);
    };
  }, [onToken, url]);
  return (
    <View className="mt-4">
      <Text className="text-text-secondary text-center">
        {t("auth:register.botCheck.label")}
      </Text>
      {url ? (
        <View style={styles.frame}>
          <WebView
            key={url}
            source={{ uri: url }}
            originWhitelist={[
              new URL(url).origin,
              "https://challenges.cloudflare.com",
            ]}
            javaScriptEnabled
            domStorageEnabled
            mixedContentMode="never"
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(request) => {
              if (isRegistrationChallengeDocument(request.url, url))
                return true;
              if (request.isTopFrame === false) {
                if (request.url === "about:blank") return true;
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
                !isRegistrationChallengeMessageSource(
                  event.nativeEvent.url,
                  url,
                )
              )
                return;
              const result = parseRegistrationChallengeMessage(
                event.nativeEvent.data,
                requestId,
              );
              if (!result) return;
              onToken(result.status === "token" ? result.token : null);
              setFailed(result.status === "error");
            }}
            onError={() => {
              if (activeDocument.current !== url) return;
              onToken(null);
              setFailed(true);
            }}
            onHttpError={() => {
              if (activeDocument.current !== url) return;
              onToken(null);
              setFailed(true);
            }}
          />
        </View>
      ) : null}
      {failed || !url ? (
        <Text
          accessibilityRole="alert"
          className="text-action-destructive-bg text-center"
        >
          {t("auth:register.botCheck.error")}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          onToken(null);
          setRetry((value) => value + 1);
        }}
        className="items-center py-2"
      >
        <Text className="text-action-primary-bg">
          {t("auth:register.actions.retry")}
        </Text>
      </Pressable>
    </View>
  );
}
const styles = StyleSheet.create({ frame: { height: 170 } });
