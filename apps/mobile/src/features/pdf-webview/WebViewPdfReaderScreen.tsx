import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { authService, lexicalMasteryApi } from "@lumoralingo/api";
import { type LookupOrigin } from "@lumoralingo/shared";
import {
  createVisualTextRegionActivityContribution,
  pdfActivity,
} from "@lumoralingo/shared/current-activity";

import { DictionaryModal } from "../../components/DictionaryModal";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { getApiBaseUrl } from "../../lib/platform-init";
import { colorTokens } from "../../styles/tokens";
import { TtsPlaybackSession } from "../../utils/ttsAudio";
import {
  buildNativePdfReaderScript,
  buildPdfLookupRequest,
  isAllowedPdfReaderUrl,
  parsePdfReaderBridgeMessage,
  type NativePdfReaderMessage,
} from "./pdfBridge";
import { resolveMobilePdfWebOrigin } from "./pdfWebOrigin";
import { useFocusedActivitySource } from "../../currentActivity/useFocusedActivitySource";

type WebViewPdfReaderScreenProps = {
  itemId: string;
};

const createBootstrapScript = (
  accessToken: string | null,
  apiBaseUrl: string,
) => {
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

export function WebViewPdfReaderScreen({
  itemId,
}: WebViewPdfReaderScreenProps) {
  const webViewRef = useRef<WebView | null>(null);
  const ttsSessionRef = useRef<TtsPlaybackSession | null>(null);
  if (!ttsSessionRef.current) {
    ttsSessionRef.current = new TtsPlaybackSession();
  }
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [loadingToken, setLoadingToken] = useState(true);
  const [readerReady, setReaderReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [focusedRegionText, setFocusedRegionText] = useState("");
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
    contextualLookupSession,
    conversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    generateImage,
    recordLookupInteraction,
    addToReview,
  } = useWordExplainer();
  const sourceId = useMemo(() => (itemId ? `pdf:${itemId}:0` : ""), [itemId]);
  const pdfActivityContribution = useMemo(
    () =>
      sourceId
        ? createVisualTextRegionActivityContribution({
            id: "mobile:webview-pdf-reader",
            platform: "mobile",
            kind: "pdf",
            title: "PDF",
            priority: 50,
            resource: { type: "pdf", id: sourceId },
            pageIndex,
            regionText: currentSentenceContext || focusedRegionText,
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
                  sentenceText: currentSentenceContext || focusedRegionText,
                  sourceId,
                }
              : undefined,
          })
        : null,
    [
      currentSentenceContext,
      focusedRegionText,
      pageIndex,
      selectedWord,
      sourceId,
    ],
  );

  useFocusedActivitySource(
    "mobile:webview-pdf-reader",
    pdfActivityContribution
      ? {
          contribution: pdfActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${sourceId}:${pageIndex}:${selectedWord || ""}:${currentSentenceContext || focusedRegionText}`,
        }
      : null,
  );

  const apiBaseUrl =
    getApiBaseUrl() || authService.getBaseUrl() || "http://localhost:8000";
  const webOrigin = useMemo(
    () =>
      resolveMobilePdfWebOrigin({
        apiBaseUrl,
        configuredWebBaseUrl: process.env.EXPO_PUBLIC_WEB_BASE_URL,
        expoHostUri: Constants.expoConfig?.hostUri,
        isDev: typeof __DEV__ !== "undefined" ? __DEV__ : false,
      }),
    [apiBaseUrl],
  );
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
      void ttsSessionRef.current?.stop();
    };
  }, []);

  const sendToReader = useCallback((message: NativePdfReaderMessage) => {
    webViewRef.current?.injectJavaScript(buildNativePdfReaderScript(message));
  }, []);

  const playDictionaryAudio = useCallback(async (text: string) => {
    try {
      await ttsSessionRef.current!.play(text);
    } catch (audioError) {
      if (audioError instanceof Error && audioError.name === "AbortError") {
        return;
      }
      console.error("Failed to play PDF dictionary audio", audioError);
    }
  }, []);

  const markDictionaryTermKnown = useCallback(
    async (word: string) => {
      try {
        await lexicalMasteryApi.set({ text: word, mastered: true });
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        closeInspector();
      } catch (masteryError) {
        console.error("Failed to mark PDF term as known", masteryError);
      }
    },
    [closeInspector, recordLookupInteraction],
  );

  const openPdfLookup = useCallback(
    (
      text: string,
      context: string,
      lookupPageIndex: number,
      lookupOrigin?: LookupOrigin,
    ) => {
      openLookup({
        text,
        sentence: context,
        keyWord: text,
        sceneKind: "pdf",
        source: {
          sourceType: "pdf",
          resourceId: sourceId,
          sourceId: `${sourceId}:page:${lookupPageIndex}`,
        },
        location: { pageIndex: lookupPageIndex },
        contextWindow: [{ text: context }],
        lookupOrigin,
      });
      pdfActivity.lookupOpened({
        sourceId: "mobile:webview-pdf-reader",
        resource: { type: "pdf", id: sourceId },
        pageIndex: lookupPageIndex,
        term: text,
        sentence: context,
      });
    },
    [openLookup, sourceId],
  );

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const message = parsePdfReaderBridgeMessage(
        event.nativeEvent.data,
        sourceId,
      );
      if (!message) return;

      const lookupRequest = buildPdfLookupRequest(message);
      if (lookupRequest) {
        setPageIndex(lookupRequest.pageIndex);
        setFocusedRegionText(lookupRequest.contextText);
        openPdfLookup(
          lookupRequest.lookupText,
          lookupRequest.contextText,
          lookupRequest.pageIndex,
        );
      }

      switch (message.type) {
        case "PDF_READY":
          setError(null);
          setReaderReady(true);
          break;
        case "PAGE_CHANGED":
          setPageIndex(Math.max(0, Math.floor(message.pageIndex)));
          setFocusedRegionText("");
          break;
        case "PDF_DIAGNOSTICS":
          break;
        case "TEXT_SELECTED":
          setPageIndex(Math.max(0, Math.floor(message.pageIndex)));
          setFocusedRegionText(message.text);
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
    },
    [openPdfLookup, sourceId],
  );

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
          injectedJavaScriptBeforeContentLoaded={
            injectedJavaScriptBeforeContentLoaded
          }
          onMessage={handleMessage}
          onShouldStartLoadWithRequest={(request) => {
            const allowed = isAllowedPdfReaderUrl(request.url, readerUrl);
            if (!allowed) setError("Blocked unexpected PDF reader navigation.");
            return allowed;
          }}
          onLoadEnd={(event) => {
            if (!isAllowedPdfReaderUrl(event.nativeEvent.url, readerUrl))
              return;
            sendToReader({
              type: "SET_AUTH",
              accessToken,
              baseUrl: apiBaseUrl,
            });
          }}
          setSupportMultipleWindows={false}
          allowsBackForwardNavigationGestures={false}
          javaScriptEnabled
          domStorageEnabled
          onError={(event) => {
            setError(
              event.nativeEvent.description || "WebView failed to load.",
            );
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
        onMarkAsKnown={markDictionaryTermKnown}
        onAddToReview={addToReview}
        onPlayAudio={playDictionaryAudio}
        onLookupInteraction={recordLookupInteraction}
        onLookupTerm={(term, origin) =>
          openPdfLookup(term, currentSentenceContext || term, pageIndex, origin)
        }
        currentSentenceContext={currentSentenceContext}
        lookupSourceMeta={{ sourceType: "pdf", sourceId }}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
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
    ...StyleSheet.absoluteFill,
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
