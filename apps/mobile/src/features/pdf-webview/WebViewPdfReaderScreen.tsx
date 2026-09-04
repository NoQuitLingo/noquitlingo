import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { authService, lexicalMasteryApi } from "@lumoralingo/api";
import {
  DEFAULT_UI_LOCALE,
  UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
  isSupportedUiLocale,
  message as describeMessage,
  type MessageDescriptor,
  type SupportedUiLocale,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { type LookupOrigin } from "@lumoralingo/shared";
import {
  createVisualTextRegionActivityContribution,
  pdfActivity,
} from "@lumoralingo/shared/current-activity";

import { DictionaryModal } from "../../components/DictionaryModal";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { getApiBaseUrl } from "../../lib/platform-init";
import { TtsPlaybackSession } from "../../utils/ttsAudio";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import { loadFreshPdfAccessToken } from "./pdfAuth";
import {
  buildNativePdfReaderScript,
  buildPdfLookupRequest,
  getPdfReaderErrorAction,
  getPdfReaderFailureMessage,
  getPdfReaderShellFailureAction,
  isAllowedPdfReaderUrl,
  parsePdfReaderBridgeMessage,
  type NativePdfReaderMessage,
} from "./pdfBridge";
import { resolveMobilePdfWebOrigin } from "./pdfWebOrigin";
import { useFocusedActivitySource } from "../../currentActivity/useFocusedActivitySource";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

type WebViewPdfReaderScreenProps = {
  itemId: string;
  onReaderUnavailable?: () => void;
};

const createBootstrapScript = (
  accessToken: string | null,
  apiBaseUrl: string,
  locale: SupportedUiLocale,
) => {
  const tokenExpiry = Date.now() + 60 * 60 * 1000;

  return `
    (function () {
      try {
        localStorage.removeItem('user_settings');
        localStorage.setItem(${JSON.stringify(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)}, ${JSON.stringify(locale)});
        localStorage.setItem('lumoralingo_mobile_pdf_backend_origin', ${JSON.stringify(apiBaseUrl)});
        localStorage.setItem('token_expiry', ${JSON.stringify(String(tokenExpiry))});
        ${accessToken ? `localStorage.setItem('access_token', ${JSON.stringify(accessToken)});` : "localStorage.removeItem('access_token');"}
      } catch (error) {}
    })();
    true;
  `;
};

export function WebViewPdfReaderScreen({
  itemId,
  onReaderUnavailable,
}: WebViewPdfReaderScreenProps) {
  const { colors } = useMobileTheme();
  const { formatMessage, locale, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const webViewRef = useRef<WebView | null>(null);
  const ttsSessionRef = useRef<TtsPlaybackSession | null>(null);
  const readerGenerationRef = useRef(0);
  const authRecoveryOwnerRef = useRef<object | null>(null);
  const authRecoveryAttemptedRef = useRef(false);
  const visualFallbackRequestedRef = useRef(false);
  const authRecoveryResetTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  if (!ttsSessionRef.current) {
    ttsSessionRef.current = new TtsPlaybackSession();
  }
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [loadingToken, setLoadingToken] = useState(true);
  const [readerReady, setReaderReady] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [focusedRegionText, setFocusedRegionText] = useState("");
  const {
    selectedWord,
    inspectorData,
    isInspecting,
    isExplaining,
    contextExplanation,
    explanationStore,
    currentSentenceContext,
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
            title: t("content:pdf.title"),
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
      locale,
      selectedWord,
      sourceId,
      t,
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
  const isDevelopmentBuild = typeof __DEV__ !== "undefined" ? __DEV__ : false;
  const webOrigin = useMemo(
    () =>
      resolveMobilePdfWebOrigin({
        apiBaseUrl,
        configuredWebBaseUrl: process.env.EXPO_PUBLIC_WEB_BASE_URL,
        expoHostUri: Constants.expoConfig?.hostUri,
        isDev: isDevelopmentBuild,
      }),
    [apiBaseUrl, isDevelopmentBuild],
  );
  const readerUrl = useMemo(
    () => `${webOrigin}/mobile-pdf/${encodeURIComponent(itemId)}`,
    [itemId, webOrigin],
  );
  const readerLocale = isSupportedUiLocale(locale) ? locale : DEFAULT_UI_LOCALE;
  const injectedJavaScriptBeforeContentLoaded = useMemo(
    () => createBootstrapScript(accessToken, apiBaseUrl, readerLocale),
    [accessToken, apiBaseUrl, readerLocale],
  );

  useEffect(() => {
    let mounted = true;
    const readerGeneration = ++readerGenerationRef.current;
    authRecoveryOwnerRef.current = null;
    authRecoveryAttemptedRef.current = false;
    visualFallbackRequestedRef.current = false;
    if (authRecoveryResetTimerRef.current) {
      clearTimeout(authRecoveryResetTimerRef.current);
      authRecoveryResetTimerRef.current = null;
    }
    setAccessToken(null);
    setError(null);
    setPageIndex(0);
    setLoadingToken(true);
    setReaderReady(false);
    void loadFreshPdfAccessToken(authService, true)
      .then((token) => {
        if (!mounted || readerGenerationRef.current !== readerGeneration)
          return;
        setAccessToken(token);
        if (!token) {
          setError(describeMessage("content:pdf.signInRequired"));
        }
      })
      .catch((tokenError) => {
        if (!mounted || readerGenerationRef.current !== readerGeneration)
          return;
        setError(
          getMobileActionFailureFeedback(
            tokenError,
            {
              titleDescriptor: describeMessage("content:pdf.unavailable"),
              messageDescriptor: describeMessage("content:pdf.prepareFailed"),
            },
            { operation: "pdf.reader.authentication.load" },
          ).messageDescriptor,
        );
      })
      .finally(() => {
        if (mounted && readerGenerationRef.current === readerGeneration) {
          setLoadingToken(false);
        }
      });
    return () => {
      mounted = false;
      if (readerGenerationRef.current === readerGeneration) {
        readerGenerationRef.current += 1;
        authRecoveryOwnerRef.current = null;
      }
    };
  }, [itemId]);

  useEffect(() => {
    return () => {
      if (authRecoveryResetTimerRef.current) {
        clearTimeout(authRecoveryResetTimerRef.current);
      }
      void ttsSessionRef.current?.stop();
    };
  }, []);

  const sendToReader = useCallback((message: NativePdfReaderMessage) => {
    webViewRef.current?.injectJavaScript(buildNativePdfReaderScript(message));
  }, []);

  useEffect(() => {
    if (!readerReady) return;
    sendToReader({ type: "SET_LOCALE", locale: readerLocale });
  }, [readerLocale, readerReady, sendToReader]);

  const requestVisualFallback = useCallback(() => {
    if (!onReaderUnavailable) return false;
    if (visualFallbackRequestedRef.current) return true;
    visualFallbackRequestedRef.current = true;
    onReaderUnavailable();
    return true;
  }, [onReaderUnavailable]);

  const handleReaderShellFailure = useCallback(
    (failure: unknown) => {
      reportMobileActionFailure(failure, {
        operation: "pdf.reader.shell.load",
      });
      const action = getPdfReaderShellFailureAction({
        isDevelopment: isDevelopmentBuild,
        visualFallbackAvailable: Boolean(onReaderUnavailable),
      });
      if (action === "fallback_visual" && requestVisualFallback()) return;

      setError(
        describeMessage(
          onReaderUnavailable
            ? "content:pdf.openHereFailed"
            : "content:pdf.openFailed",
        ),
      );
      setReaderReady(true);
    },
    [isDevelopmentBuild, onReaderUnavailable, requestVisualFallback],
  );

  const recoverReaderAuthentication = useCallback(async () => {
    if (authRecoveryOwnerRef.current) return;
    if (authRecoveryAttemptedRef.current) {
      setError(describeMessage("content:pdf.sessionExpired"));
      setReaderReady(true);
      return;
    }

    const readerGeneration = readerGenerationRef.current;
    const recoveryOwner = {};
    authRecoveryOwnerRef.current = recoveryOwner;
    authRecoveryAttemptedRef.current = true;
    if (authRecoveryResetTimerRef.current) {
      clearTimeout(authRecoveryResetTimerRef.current);
      authRecoveryResetTimerRef.current = null;
    }
    setError(null);
    setReaderReady(false);
    try {
      const token = await loadFreshPdfAccessToken(authService, true);
      if (
        readerGenerationRef.current !== readerGeneration ||
        authRecoveryOwnerRef.current !== recoveryOwner
      )
        return;
      if (!token) {
        setError(describeMessage("content:pdf.sessionExpired"));
        setReaderReady(true);
        return;
      }
      setAccessToken(token);
      sendToReader({
        type: "SET_AUTH",
        accessToken: token,
        baseUrl: apiBaseUrl,
        retry: true,
      });
    } catch (authError) {
      if (
        readerGenerationRef.current === readerGeneration &&
        authRecoveryOwnerRef.current === recoveryOwner
      ) {
        reportMobileActionFailure(authError, {
          operation: "pdf.reader.authentication.refresh",
        });
        setError(describeMessage("content:pdf.sessionRefreshFailed"));
        setReaderReady(true);
      }
    } finally {
      if (authRecoveryOwnerRef.current === recoveryOwner) {
        authRecoveryOwnerRef.current = null;
      }
    }
  }, [apiBaseUrl, sendToReader]);

  const retryReaderAfterRevisionChange = useCallback(() => {
    if (!accessToken) {
      void recoverReaderAuthentication();
      return;
    }
    setError(null);
    setReaderReady(false);
    sendToReader({
      type: "SET_AUTH",
      accessToken,
      baseUrl: apiBaseUrl,
      retry: true,
    });
  }, [accessToken, apiBaseUrl, recoverReaderAuthentication, sendToReader]);

  const retryReader = useCallback(() => {
    setError(null);
    setReaderReady(false);
    if (!accessToken) {
      void recoverReaderAuthentication();
      return;
    }
    webViewRef.current?.reload();
  }, [accessToken, recoverReaderAuthentication]);

  const playDictionaryAudio = useCallback(async (text: string) => {
    try {
      await ttsSessionRef.current!.play(text);
    } catch (audioError) {
      if (audioError instanceof Error && audioError.name === "AbortError") {
        return;
      }
      reportMobileActionFailure(audioError, {
        operation: "pdf.dictionary_audio.play",
      });
      showNativeNotice({
        message: describeMessage("content:pdf.pronunciationFailed"),
        tone: "warning",
        dedupeKey: "pdf-dictionary-audio-failed",
      });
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
        void showNativeAlert(
          getMobileActionFailureFeedback(
            masteryError,
            {
              titleDescriptor: describeMessage("content:pdf.wordKnownFailed"),
              messageDescriptor: describeMessage(
                "content:pdf.saveChangeFailed",
              ),
            },
            { operation: "pdf.lexical_mastery.mark_known" },
          ),
        );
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
          if (authRecoveryAttemptedRef.current) {
            if (authRecoveryResetTimerRef.current) {
              clearTimeout(authRecoveryResetTimerRef.current);
            }
            authRecoveryResetTimerRef.current = setTimeout(() => {
              authRecoveryAttemptedRef.current = false;
              authRecoveryResetTimerRef.current = null;
            }, 5000);
          }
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
        case "PDF_ERROR": {
          const errorAction = getPdfReaderErrorAction(message);
          if (errorAction === "refresh_auth") {
            void recoverReaderAuthentication();
            break;
          }
          if (errorAction === "retry_document") {
            retryReaderAfterRevisionChange();
            break;
          }
          if (errorAction === "ignore") break;
          reportMobileActionFailure(
            { status: message.status, code: message.code },
            { operation: `pdf.reader.${message.operation || "unknown"}` },
          );
          setError(getPdfReaderFailureMessage(message));
          setReaderReady(true);
          break;
        }
        default:
          break;
      }
    },
    [
      openPdfLookup,
      recoverReaderAuthentication,
      retryReaderAfterRevisionChange,
      sourceId,
    ],
  );

  if (!itemId) {
    return (
      <SafeAreaView style={themedStyles.container}>
        <View style={themedStyles.loadingOverlay}>
          <Text accessibilityRole="alert" style={themedStyles.errorText}>
            {t("content:pdf.unavailableShort")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.back()}
            style={themedStyles.secondaryButton}
          >
            <Text style={themedStyles.secondaryButtonText}>
              {t("common:actions.back")}
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      style={themedStyles.container}
      edges={["top", "left", "right"]}
    >
      {!loadingToken && accessToken ? (
        <WebView
          ref={webViewRef}
          source={{ uri: readerUrl }}
          style={themedStyles.webView}
          originWhitelist={["http://*", "https://*"]}
          injectedJavaScriptBeforeContentLoaded={
            injectedJavaScriptBeforeContentLoaded
          }
          onMessage={handleMessage}
          onShouldStartLoadWithRequest={(request) => {
            const allowed = isAllowedPdfReaderUrl(request.url, readerUrl);
            if (!allowed) {
              reportMobileActionFailure(
                { code: "pdf_reader_navigation_blocked" },
                {
                  operation: "pdf.reader.navigation",
                  severity: "warning",
                },
              );
              setError(describeMessage("content:pdf.unsupportedPage"));
              setReaderReady(true);
            }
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
            if (isAllowedPdfReaderUrl(event.nativeEvent.url, readerUrl)) {
              handleReaderShellFailure(event.nativeEvent);
              return;
            }
            reportMobileActionFailure(
              { code: "pdf_webview_load_failed" },
              { operation: "pdf.reader.webview.load" },
            );
            setError(describeMessage("content:pdf.openFailed"));
            setReaderReady(true);
          }}
          onHttpError={(event) => {
            if (isAllowedPdfReaderUrl(event.nativeEvent.url, readerUrl)) {
              handleReaderShellFailure(event.nativeEvent);
              return;
            }
            reportMobileActionFailure(
              {
                code: "pdf_webview_http_error",
                status: event.nativeEvent.statusCode,
              },
              { operation: "pdf.reader.webview.load" },
            );
            setError(describeMessage("content:pdf.openFailed"));
            setReaderReady(true);
          }}
        />
      ) : null}
      {loadingToken || (!readerReady && !error) ? (
        <View style={themedStyles.loadingOverlay} pointerEvents="auto">
          <ActivityIndicator color={colors.action.primaryBg} />
          <Text style={themedStyles.loadingText}>
            {t("content:pdf.loading")}
          </Text>
        </View>
      ) : null}
      {error ? (
        <View style={themedStyles.loadingOverlay} pointerEvents="auto">
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            style={themedStyles.errorText}
          >
            {formatMessage(error)}
          </Text>
          <View style={themedStyles.errorActions}>
            <Pressable
              accessibilityRole="button"
              onPress={retryReader}
              style={themedStyles.primaryButton}
            >
              <Text style={themedStyles.primaryButtonText}>
                {t("common:actions.retry")}
              </Text>
            </Pressable>
            {onReaderUnavailable ? (
              <Pressable
                accessibilityRole="button"
                onPress={requestVisualFallback}
                style={themedStyles.secondaryButton}
              >
                <Text style={themedStyles.secondaryButtonText}>
                  {t("content:pdf.useVisualReader")}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => router.back()}
              style={themedStyles.secondaryButton}
            >
              <Text style={themedStyles.secondaryButtonText}>
                {t("common:actions.back")}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        explanationStore={explanationStore}
        isInspecting={isInspecting}
        isExplaining={isExplaining}
        selectedWord={selectedWord}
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

const styles = createThemedStyles(({ colors }) => ({
  container: {
    flex: 1,
    backgroundColor: colors.surface.canvas,
  },
  webView: {
    flex: 1,
    backgroundColor: colors.surface.canvas,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface.canvas,
    padding: 24,
  },
  loadingText: {
    marginTop: 10,
    color: colors.text.muted,
    fontSize: 13,
    fontWeight: "600",
  },
  errorText: {
    color: colors.status.danger,
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  errorActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    justifyContent: "center",
    marginTop: 18,
  },
  primaryButton: {
    backgroundColor: colors.action.primaryBg,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  primaryButtonText: {
    color: colors.text.inverse,
    fontSize: 13,
    fontWeight: "700",
  },
  secondaryButton: {
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  secondaryButtonText: {
    color: colors.text.primary,
    fontSize: 13,
    fontWeight: "700",
  },
}));
