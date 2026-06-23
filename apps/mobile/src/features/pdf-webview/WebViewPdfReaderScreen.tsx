import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import type { AudioPlayer } from "expo-audio";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { authService } from "@lumoralingo/api";

import { DictionaryModal } from "../../components/DictionaryModal";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { getApiBaseUrl } from "../../lib/platform-init";
import { colorTokens } from "../../styles/tokens";
import { playAuthenticatedTts, stopTtsPlayback } from "../../utils/ttsAudio";
import {
  buildNativePdfReaderScript,
  buildPdfLookupRequest,
  isAllowedPdfReaderUrl,
  parsePdfReaderBridgeMessage,
  type NativePdfReaderMessage,
} from "./pdfBridge";

type WebViewPdfReaderScreenProps = {
  itemId: string;
};

const normalizeOrigin = (value: string) => value.trim().replace(/\/+$/, "");

const resolveMobilePdfWebOrigin = (apiBaseUrl: string) => {
  const configured = process.env.EXPO_PUBLIC_WEB_BASE_URL;
  if (configured?.trim()) return normalizeOrigin(configured);

  try {
    const parsed = new URL(apiBaseUrl);
    if (parsed.hostname && (parsed.port === "8000" || parsed.port === "")) {
      parsed.port = "5173";
      return normalizeOrigin(parsed.toString());
    }
  } catch {
    // Fall through to Expo host detection.
  }

  const hostUri = Constants.expoConfig?.hostUri;
  const host = hostUri?.split(":")[0];
  if (host) return `http://${host}:5173`;
  return "http://localhost:5173";
};

const createBootstrapScript = (accessToken: string | null, apiBaseUrl: string) => {
  const tokenExpiry = Date.now() + 60 * 60 * 1000;

  return `
    (function () {
      try {
        localStorage.removeItem('user_settings');
        localStorage.setItem('lumoralingo_mobile_pdf_backend_origin', ${JSON.stringify(apiBaseUrl)});
        localStorage.setItem('token_expiry', ${JSON.stringify(String(tokenExpiry))});
        ${accessToken ? `localStorage.setItem('access_token', ${JSON.stringify(accessToken)});` : "localStorage.removeItem('access_token');"}
      } catch (error) {}
    })();
    true;
  `;
};

async function loadFreshAccessToken(forceRefresh = false) {
  let token = await authService.getAccessToken();
  if (token && (forceRefresh || (await authService.isTokenExpired()))) {
    try {
      await authService.refreshAccessToken();
      token = await authService.getAccessToken();
    } catch {
      token = null;
    }
  }
  return token;
}

export function WebViewPdfReaderScreen({ itemId }: WebViewPdfReaderScreenProps) {
  const webViewRef = useRef<WebView | null>(null);
  const ttsSoundRef = useRef<AudioPlayer | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [loadingToken, setLoadingToken] = useState(true);
  const [readerReady, setReaderReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const {
    selectedWord,
    inspectorData,
    isInspecting,
    isExplaining,
    contextExplanation,
    currentSentenceContext,
    isPhrase,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    handleWordClick,
    closeInspector,
    changeExplainStyle,
    generateImage,
  } = useWordExplainer();
  const sourceId = useMemo(() => (itemId ? `pdf:${itemId}:0` : ""), [itemId]);
  const apiBaseUrl = getApiBaseUrl() || authService.getBaseUrl() || "http://localhost:8000";
  const webOrigin = useMemo(() => resolveMobilePdfWebOrigin(apiBaseUrl), [apiBaseUrl]);
  const readerUrl = useMemo(
    () => `${webOrigin}/mobile-pdf/${encodeURIComponent(itemId)}`,
    [itemId, webOrigin],
  );
  const injectedJavaScriptBeforeContentLoaded = useMemo(
    () => createBootstrapScript(accessToken, apiBaseUrl),
    [accessToken, apiBaseUrl],
  );

  useEffect(() => {
    let mounted = true;
    setLoadingToken(true);
    setReaderReady(false);
    void loadFreshAccessToken(true)
      .then((token) => {
        if (mounted) setAccessToken(token);
      })
      .finally(() => {
        if (mounted) setLoadingToken(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      void stopTtsPlayback(ttsSoundRef.current);
      ttsSoundRef.current = null;
    };
  }, []);

  const sendToReader = useCallback((message: NativePdfReaderMessage) => {
    webViewRef.current?.injectJavaScript(buildNativePdfReaderScript(message));
  }, []);

  const playDictionaryAudio = useCallback(async (text: string) => {
    try {
      ttsSoundRef.current = await playAuthenticatedTts(text, ttsSoundRef.current);
    } catch (audioError) {
      console.error("Failed to play PDF dictionary audio", audioError);
    }
  }, []);

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    const message = parsePdfReaderBridgeMessage(event.nativeEvent.data, sourceId);
    if (!message) return;

    const lookupRequest = buildPdfLookupRequest(message);
    if (lookupRequest) {
      handleWordClick(lookupRequest.lookupText, lookupRequest.contextText, lookupRequest.lookupText, {
        sourceType: lookupRequest.sourceType,
        sourceId: lookupRequest.sourceId,
      });
    }

    switch (message.type) {
      case "PDF_READY":
        setError(null);
        setReaderReady(true);
        break;
      case "PAGE_CHANGED":
        break;
      case "PDF_DIAGNOSTICS":
        break;
      case "TEXT_SELECTED":
        break;
      case "HIGHLIGHT_CREATED":
        break;
      case "HIGHLIGHT_DELETED":
        break;
      case "PDF_ERROR":
        setError(message.message || "PDF reader failed.");
        setReaderReady(true);
        break;
      default:
        break;
    }
  }, [handleWordClick, sourceId]);

  if (!itemId) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.loadingOverlay}>
          <Text style={styles.errorText}>Missing PDF item.</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
      {!loadingToken ? (
        <WebView
          ref={webViewRef}
          source={{ uri: readerUrl }}
          style={styles.webView}
          originWhitelist={["http://*", "https://*"]}
          injectedJavaScriptBeforeContentLoaded={injectedJavaScriptBeforeContentLoaded}
          onMessage={handleMessage}
          onShouldStartLoadWithRequest={(request) => {
            const allowed = isAllowedPdfReaderUrl(request.url, readerUrl);
            if (!allowed) setError("Blocked unexpected PDF reader navigation.");
            return allowed;
          }}
          onLoadEnd={(event) => {
            if (!isAllowedPdfReaderUrl(event.nativeEvent.url, readerUrl)) return;
            sendToReader({ type: "SET_AUTH", accessToken, baseUrl: apiBaseUrl });
          }}
          setSupportMultipleWindows={false}
          allowsBackForwardNavigationGestures={false}
          javaScriptEnabled
          domStorageEnabled
          onError={(event) => {
            setError(event.nativeEvent.description || "WebView failed to load.");
            setReaderReady(true);
          }}
          onHttpError={(event) => {
            setError(`HTTP ${event.nativeEvent.statusCode}`);
            setReaderReady(true);
          }}
        />
      ) : null}
      {loadingToken || (!readerReady && !error) ? (
        <View style={styles.loadingOverlay} pointerEvents="auto">
          <ActivityIndicator color={colorTokens.action.primaryBg} />
          <Text style={styles.loadingText}>Loading PDF</Text>
        </View>
      ) : null}
      {error ? (
        <View style={styles.loadingOverlay} pointerEvents="auto">
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        isInspecting={isInspecting}
        isExplaining={isExplaining}
        selectedWord={selectedWord}
        isPhrase={isPhrase}
        explainStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        imagePrompt={imagePrompt}
        onExplainStyle={changeExplainStyle}
        onGenerateImage={generateImage}
        onMarkAsKnown={() => {}}
        onAddToReview={() => {}}
        onPlayAudio={playDictionaryAudio}
        currentSentenceContext={currentSentenceContext}
        lookupSourceMeta={{ sourceType: "pdf", sourceId }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colorTokens.surface.canvas,
  },
  webView: {
    flex: 1,
    backgroundColor: colorTokens.surface.canvas,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colorTokens.surface.canvas,
    padding: 24,
  },
  loadingText: {
    marginTop: 10,
    color: colorTokens.text.muted,
    fontSize: 13,
    fontWeight: "600",
  },
  errorText: {
    color: colorTokens.status.danger,
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
});
