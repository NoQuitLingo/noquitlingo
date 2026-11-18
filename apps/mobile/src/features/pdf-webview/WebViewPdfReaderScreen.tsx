import { playMobileHaptic } from "../../lib/mobileHaptics";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import {
  authService,
  AuthSessionExpiredError,
  lexicalMasteryApi,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import { useAuthStore } from "@lumoralingo/store";
import { randomUUID } from "expo-crypto";
import {
  DEFAULT_UI_LOCALE,
  UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
  isSupportedUiLocale,
  message as describeMessage,
  type MessageDescriptor,
  type SupportedUiLocale,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  parsePdfReaderSession,
  isPdfReaderSessionAdmitted,
  pdfReaderSessionDeadline,
  notifyContentProgressChanged,
  unwrapPdfReaderMessage,
  type PdfReaderSession,
  createPdfPageProgressHost,
  type LookupOrigin,
} from "@lumoralingo/shared";
import {
  createLocalPdfAnnotationsPort,
  createPdfAnnotationsHost,
  getLocalDataRuntime,
  type PdfAnnotationsPort,
} from "@lumoralingo/shared/pdf-annotations";
import {
  createVisualTextRegionActivityContribution,
  pdfActivity,
} from "@lumoralingo/shared/current-activity";

import { DictionaryModal } from "../../components/DictionaryModal";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import {
  getMobileClientCache,
  openMobileCacheStorage,
  subscribeMobileCacheStorage,
} from "../../lib/mobileClientCache";
import {
  createPdfReaderCacheHost,
  cacheDomainsForMutation,
  PDF_CACHE_BRIDGE_MAX_MESSAGE_CHARS,
} from "@lumoralingo/shared/client-cache";
import { mobilePageProgressStore } from "../../lib/mobilePageProgress";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import { usePdfReadingActivity } from "./usePdfReadingActivity";
import {
  useActiveLearning,
  useLearningAttempt,
} from "../../telemetry/useActiveLearning";
import { usePdfResumePreview } from "./usePdfResumePreview";
import { PdfResumePreviewOverlay } from "./PdfResumePreviewOverlay";
import {
  buildNativePdfReaderScript,
  buildPdfLookupRequest,
  getPdfReaderErrorAction,
  getPdfReaderFailureMessage,
  getPdfReaderShellFailureAction,
  isAllowedPdfReaderMessageUrl,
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
  session: PdfReaderSession | null,
  locale: SupportedUiLocale,
  colorScheme: "light" | "dark",
) => {
  return `
    (function () {
      window.__lumoraNativePdfBootstrap = ${JSON.stringify({ session, accessToken, colorScheme })};
      try {
        localStorage.setItem(${JSON.stringify(UI_LOCALE_BOOTSTRAP_STORAGE_KEY)}, ${JSON.stringify(locale)});
      } catch (error) {}
    })();
    true;
  `;
};

export function WebViewPdfReaderScreen(props: WebViewPdfReaderScreenProps) {
  const cache = getMobileClientCache();
  const [generation, setGeneration] = useState(0);
  const authAdmission = useAuthStore((state) =>
    JSON.stringify([
      state.sessionScope,
      state.user?.id ?? null,
      state.retainedLocalAccess,
    ]),
  );
  // A -> B -> A in one React batch must still replace the native WebView.
  useLayoutEffect(
    () =>
      cache.subscribe((change) => {
        if (change.kind === "scope") setGeneration((value) => value + 1);
      }),
    [cache],
  );
  return (
    <NativePdfReaderLifetime
      key={`${generation}:${cache.getScope()}:${authAdmission}:${props.itemId}`}
      {...props}
      onRestart={() => setGeneration((value) => value + 1)}
    />
  );
}

function NativePdfReaderLifetime({
  itemId,
  onReaderUnavailable,
  onRestart,
}: WebViewPdfReaderScreenProps & { onRestart: () => void }) {
  const { colors, colorScheme } = useMobileTheme();
  const { formatMessage, locale, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const webViewRef = useRef<WebView | null>(null);
  const cache = getMobileClientCache();
  const [runtimeGuard] = useState(() =>
    authService.captureLocalAdmissionGuard(),
  );
  const [session] = useState(() => {
    const auth = useAuthStore.getState();
    const scope = cache.getScope();
    if (
      !scope ||
      !auth.user ||
      auth.sessionScope !== scope ||
      (!auth.retainedLocalAccess &&
        (!auth.displayUntil || auth.displayUntil <= Date.now()))
    )
      return null;
    return parsePdfReaderSession(
      {
        ...(auth.retainedLocalAccess
          ? { version: 2, admission: "retained-local", displayUntil: null }
          : { version: 1, displayUntil: auth.displayUntil }),
        id: randomUUID(),
        scope,
        sourceId: `pdf:${itemId}:0`,
        baseUrl: authService.getBaseUrl(),
      },
      `pdf:${itemId}:0`,
    );
  });
  const aliveRef = useRef(true);
  const progressHostRef = useRef<ReturnType<
    typeof createPdfPageProgressHost
  > | null>(null);
  const cacheHostRef = useRef<ReturnType<
    typeof createPdfReaderCacheHost
  > | null>(null);
  const annotationsHostRef = useRef<ReturnType<
    typeof createPdfAnnotationsHost
  > | null>(null);
  const isCurrent = useCallback(
    () =>
      Boolean(
        aliveRef.current &&
        runtimeGuard() &&
        session &&
        cache.getScope() === session.scope &&
        useAuthStore.getState().sessionScope === session.scope &&
        Boolean(useAuthStore.getState().user) &&
        (session.version === 1 ||
          useAuthStore.getState().retainedLocalAccess ||
          (useAuthStore.getState().displayUntil ?? 0) > Date.now()) &&
        isPdfReaderSessionAdmitted(session),
      ),
    [cache, runtimeGuard, session],
  );
  const readerGenerationRef = useRef(0);
  const authRecoveryRef = useRef<Promise<string | null> | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  const visualFallbackRequestedRef = useRef(false);
  const documentLoadStartedRef = useRef(false);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [loadingToken, setLoadingToken] = useState(true);
  const [readerReady, setReaderReady] = useState(false);
  const [readerTitle, setReaderTitle] = useState("");
  const [pageRendered, setPageRendered] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [focusedRegionText, setFocusedRegionText] = useState("");
  const {
    selectedWord,
    inspectorData,
    isInspecting,
    retryDictionary,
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
  // Final activity may flush during unmount after the WebView callback guard
  // retires. Account/runtime admission, not the mounted view, owns that write.
  const isActivityCurrent = useCallback(
    () =>
      Boolean(
        runtimeGuard() &&
        session &&
        cache.getScope() === session.scope &&
        useAuthStore.getState().sessionScope === session.scope &&
        Boolean(useAuthStore.getState().user) &&
        (session.version === 1 ||
          useAuthStore.getState().retainedLocalAccess ||
          (useAuthStore.getState().displayUntil ?? 0) > Date.now()) &&
        isPdfReaderSessionAdmitted(session),
      ),
    [cache, runtimeGuard, session],
  );
  useLearningAttempt("reading", sourceId, Boolean(sourceId));
  const recordActiveLearning = useActiveLearning(
    pageRendered && !error,
    sourceId,
  );
  const recordReadingInteraction = usePdfReadingActivity({
    sourceId,
    enabled: pageRendered && !error,
    isCurrent: isActivityCurrent,
  });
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

  const apiBaseUrl = session?.baseUrl ?? "";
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
    () =>
      createBootstrapScript(accessToken, session, readerLocale, colorScheme),
    [accessToken, session, readerLocale, colorScheme],
  );

  useLayoutEffect(() => {
    aliveRef.current = true;
    const retire = () => {
      aliveRef.current = false;
      readerGenerationRef.current += 1;
    };
    const retireScope = () => {
      retire();
      if (session)
        webViewRef.current?.injectJavaScript(
          buildNativePdfReaderScript({ type: "RETIRE" }, session),
        );
      webViewRef.current?.stopLoading();
    };
    const unsubscribe = cache.subscribe((change) => {
      if (change.kind === "scope") retireScope();
    });
    return () => {
      unsubscribe();
      // React StrictMode probes cleanup/setup without destroying the native
      // view. Actual unmount destroys it; only scope retirement stops it here.
      retire();
    };
  }, [cache, session]);

  useEffect(() => {
    if (!session) return;
    const deadline = pdfReaderSessionDeadline(session);
    if (deadline === null) return;
    const timer = setTimeout(
      () => {
        if (
          aliveRef.current &&
          runtimeGuard() &&
          cache.getScope() === session.scope
        )
          onRestart();
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [cache, onRestart, runtimeGuard, session]);

  useEffect(() => {
    let mounted = true;
    const readerGeneration = ++readerGenerationRef.current;
    authRecoveryRef.current = null;
    visualFallbackRequestedRef.current = false;
    setAccessToken(null);
    setError(null);
    setPageIndex(0);
    setLoadingToken(true);
    setReaderReady(false);
    setReaderTitle("");
    // Cached admission can display before any refresh HTTP. The host will handle
    // a real 401 independently; an expired stored token does not delay first paint.
    void runWithRequestDeadline(
      () =>
        isCurrent() ? authService.getAccessToken() : Promise.resolve(null),
      2_000,
    )
      .then((token) => {
        if (
          !mounted ||
          readerGenerationRef.current !== readerGeneration ||
          (token && !isCurrent())
        )
          return;
        accessTokenRef.current = token;
        setAccessToken(token);
        if (!token && session?.version !== 2) {
          setError(describeMessage("content:pdf.signInRequired"));
        }
      })
      .catch((tokenError) => {
        if (
          !mounted ||
          readerGenerationRef.current !== readerGeneration ||
          session?.version === 2
        )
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
        authRecoveryRef.current = null;
      }
    };
  }, [isCurrent, itemId, session]);

  const sendToReader = useCallback(
    (message: NativePdfReaderMessage) => {
      if (!session || !isCurrent()) return;
      webViewRef.current?.injectJavaScript(
        buildNativePdfReaderScript(message, session),
      );
    },
    [isCurrent, session],
  );

  useLayoutEffect(() => {
    if (!session) return;
    const host = createPdfReaderCacheHost({
      session,
      isCurrent,
      canRestore: () => cache.canRestoreScope(session.scope),
      getStorage: openMobileCacheStorage,
      invalidate: (reason, mode) =>
        cache.invalidateScope(session.scope, ["visual-content"], reason, mode),
      postMessage: sendToReader,
    });
    cacheHostRef.current = host;
    const progressHost = createPdfPageProgressHost({
      session,
      isCurrent,
      store: mobilePageProgressStore,
      postMessage: sendToReader,
    });
    progressHostRef.current = progressHost;
    const runtime = getLocalDataRuntime(cache);
    let admittedPort: PdfAnnotationsPort | undefined;
    const resolvePort = async () => {
      if (!runtime || !isCurrent())
        throw Object.assign(new Error("storage-unavailable"), {
          code: "storage-unavailable",
        });
      const context = await runtime.context();
      if (!isCurrent() || context.scope !== session.scope)
        throw Object.assign(new Error("retired"), { code: "retired" });
      // Opening the native business database may still be in flight when the
      // reader mounts. That is a wait for this runtime, never a browser fallback.
      admittedPort ??= createLocalPdfAnnotationsPort(runtime);
      return admittedPort;
    };
    const annotationsPort: PdfAnnotationsPort = {
      list: async (...args) => (await resolvePort()).list(...args),
      create: async (...args) => (await resolvePort()).create(...args),
      remove: async (...args) => (await resolvePort()).remove(...args),
      subscribe: (_sourceId, _revision, listener) =>
        runtime?.subscribe((change) => {
          if (
            isCurrent() &&
            (!change ||
              !change.collections.length ||
              change.collections.includes("pdf-annotations") ||
              change.collections.includes("resource-snapshots"))
          )
            listener();
        }) ?? (() => {}),
    };
    const annotationsHost = createPdfAnnotationsHost({
      session,
      isCurrent,
      port: annotationsPort,
      getManifest: async () => {
        const manifest = await host.restoreManifest("en-US");
        return manifest
          ? {
              sourceId: manifest.id,
              revision: manifest.metadata.document_revision,
              pageCount: manifest.metadata.page_count,
            }
          : null;
      },
      postMessage: sendToReader,
    });
    annotationsHostRef.current = annotationsHost;
    const unsubscribe = subscribeMobileCacheStorage((change) => {
      if (
        change.scope === session.scope &&
        (!change.domains || change.domains.includes("visual-content"))
      )
        sendToReader({
          type: "PDF_CACHE_INVALIDATED",
          change: { ...change, domains: ["visual-content"] },
        });
    });
    const unsubscribeDenial = cache.subscribe((change) => {
      if (
        change.kind === "denied" &&
        change.scope === session.scope &&
        (!change.domains || change.domains.includes("visual-content"))
      )
        sendToReader({
          type: "PDF_CACHE_INVALIDATED",
          change: {
            scope: session.scope,
            domains: ["visual-content"],
            reason: change.reason,
          },
        });
    });
    return () => {
      host.dispose();
      progressHost.dispose();
      annotationsHost.dispose();
      if (annotationsHostRef.current === annotationsHost)
        annotationsHostRef.current = null;
      if (progressHostRef.current === progressHost)
        progressHostRef.current = null;
      if (cacheHostRef.current === host) cacheHostRef.current = null;
      unsubscribe();
      unsubscribeDenial();
    };
  }, [cache, isCurrent, sendToReader, session]);

  const preview = usePdfResumePreview({
    session,
    isCurrent,
    locale: readerLocale,
    hasPainted: pageRendered,
    cacheHost: cacheHostRef,
    canAcquire: () =>
      Boolean(
        accessTokenRef.current &&
        isCurrent() &&
        (getLocalDataRuntime(cache)?.canSynchronize() ??
          session?.version === 1),
      ),
  });
  const previewActions = preview.actions;
  useLayoutEffect(() => {
    if (error) previewActions.retire();
  }, [error, previewActions]);

  useEffect(() => {
    if (!readerReady) return;
    sendToReader({ type: "SET_LOCALE", locale: readerLocale });
  }, [readerLocale, readerReady, sendToReader]);

  useEffect(() => {
    if (readerReady) sendToReader({ type: "SET_THEME", colorScheme });
  }, [colorScheme, readerReady, sendToReader]);

  const requestVisualFallback = useCallback(() => {
    if (!onReaderUnavailable) return false;
    if (visualFallbackRequestedRef.current) return true;
    visualFallbackRequestedRef.current = true;
    onReaderUnavailable();
    return true;
  }, [onReaderUnavailable]);

  const handleReaderShellFailure = useCallback(
    (failure: unknown) => {
      if (!isCurrent()) return;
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
    [isCurrent, isDevelopmentBuild, onReaderUnavailable, requestVisualFallback],
  );

  const recoverReaderAuthentication = useCallback(
    async (requestId: number) => {
      if (!isCurrent()) return;
      const readerGeneration = readerGenerationRef.current;
      if (!authRecoveryRef.current) {
        authRecoveryRef.current = runWithRequestDeadline(async () => {
          const currentToken = await authService.getAccessToken();
          if (!isCurrent()) return null;
          const expired = currentToken
            ? await authService.isTokenExpired()
            : true;
          if (!isCurrent()) return null;
          // Other native requests may already have rotated the rejected bearer.
          if (
            currentToken &&
            currentToken !== accessTokenRef.current &&
            !expired
          )
            return currentToken;
          await authService.refreshAccessToken();
          return isCurrent() ? authService.getAccessToken() : null;
        }, 12_000);
      }
      const recovery = authRecoveryRef.current;
      try {
        const token = await recovery;
        if (!isCurrent() || readerGenerationRef.current !== readerGeneration)
          return;
        if (!token) throw new AuthSessionExpiredError();
        accessTokenRef.current = token;
        setAccessToken(token);
        sendToReader({ type: "SET_AUTH", accessToken: token, requestId });
      } catch (authError) {
        if (!isCurrent() || readerGenerationRef.current !== readerGeneration)
          return;
        const expired =
          authError instanceof AuthSessionExpiredError ||
          (authError as { status?: number } | null)?.status === 401;
        sendToReader({
          type: "PDF_AUTH_FAILED",
          requestId,
          status: expired ? 401 : 503,
        });
        reportMobileActionFailure(authError, {
          operation: "pdf.reader.authentication.refresh",
        });
      } finally {
        if (authRecoveryRef.current === recovery)
          authRecoveryRef.current = null;
      }
    },
    [isCurrent, sendToReader],
  );

  const retryReader = useCallback(() => {
    if (!session || !isCurrent()) {
      onRestart();
      return;
    }
    if (
      (!accessToken && session.version !== 2) ||
      !readerReady ||
      !pageRendered
    ) {
      onRestart();
      return;
    }
    // Retry inside the same reader; do not discard its viewport/bookmark owner.
    setError(null);
    sendToReader({
      type: "SET_AUTH",
      accessToken: accessTokenRef.current,
      retry: true,
    });
  }, [
    accessToken,
    isCurrent,
    onRestart,
    pageRendered,
    readerReady,
    sendToReader,
    session,
  ]);

  const markDictionaryTermKnown = useCallback(
    async (word: string) => {
      if (!isCurrent()) return;
      try {
        await lexicalMasteryApi.set({ text: word, mastered: true });
        if (!isCurrent()) return;
        playMobileHaptic("confirm", isCurrent);
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        closeInspector();
      } catch (masteryError) {
        if (!isCurrent()) return;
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
    [closeInspector, isCurrent, recordLookupInteraction],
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
      if (
        !session ||
        !isCurrent() ||
        event.nativeEvent.data.length > PDF_CACHE_BRIDGE_MAX_MESSAGE_CHARS ||
        !isAllowedPdfReaderMessageUrl(event.nativeEvent.url, readerUrl)
      )
        return;
      const payload = unwrapPdfReaderMessage(event.nativeEvent.data, session);
      if (
        cacheHostRef.current?.handle(payload) ||
        progressHostRef.current?.handle(payload) ||
        annotationsHostRef.current?.handle(payload)
      )
        return;
      const message = parsePdfReaderBridgeMessage(
        JSON.stringify(payload) ?? "null",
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
        case "PDF_AUTH_REQUIRED":
          void recoverReaderAuthentication(message.requestId);
          break;
        case "PDF_PAGE_RENDERED":
          previewActions.rendered(message.documentRevision, message.pageIndex);
          setPageRendered(true);
          break;
        case "PDF_INTERACTION":
          recordActiveLearning();
          recordReadingInteraction();
          break;
        case "PDF_CONTENT_CHANGED":
          if (message.operation === "progress")
            notifyContentProgressChanged({
              sourceType: "pdf",
              sourceId,
              status: "progress",
              origin: "mobile",
            });
          else
            void cache.invalidate(
              cacheDomainsForMutation({
                method: "POST",
                path: "/api/content/ocr/jobs",
              }),
            );
          break;
        case "PDF_READY":
          previewActions.ready(message.documentRevision, message.pageCount);
          setReaderTitle(message.title?.trim() || "");
          setError(null);
          setReaderReady(true);
          break;
        case "PAGE_CHANGED":
          previewActions.pageChanged(message.pageIndex);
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
          if (errorAction === "retry_document") {
            setError(getPdfReaderFailureMessage(message));
            setReaderReady(true);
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
      recordActiveLearning,
      recordReadingInteraction,
      sourceId,
      session,
      isCurrent,
      readerUrl,
      cache,
      previewActions,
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
      <View style={themedStyles.toolbar}>
        <Pressable
          testID="native-pdf-back"
          accessibilityRole="button"
          accessibilityLabel={t("common:actions.back")}
          onPress={() => router.back()}
          style={themedStyles.toolbarButton}
        >
          <Text style={themedStyles.secondaryButtonText}>
            {t("common:actions.back")}
          </Text>
        </Pressable>
        <Pressable
          testID="native-pdf-title"
          accessibilityRole="button"
          accessibilityLabel={readerTitle || t("content:pdf.readerTitle")}
          disabled={!readerTitle}
          onPress={() => {
            void showNativeAlert({
              title: t("content:pdf.title"),
              message: readerTitle,
            });
          }}
          style={themedStyles.toolbarTitleButton}
        >
          <Text numberOfLines={1} style={themedStyles.toolbarTitle}>
            {readerTitle || t("content:pdf.readerTitle")}
          </Text>
        </Pressable>
      </View>
      <View style={themedStyles.readerSurface}>
        {!loadingToken &&
        session &&
        (accessToken || session.version === 2) &&
        isCurrent() ? (
          <WebView
            ref={webViewRef}
            // Revalidate the deployable reader shell instead of keeping an old
            // HTML/asset graph in WebKit's heuristic cache across app upgrades.
            // Document bytes, annotations and the instant preview keep native owners.
            source={{
              uri: readerUrl,
              headers: { "Cache-Control": "no-cache" },
            }}
            style={themedStyles.webView}
            originWhitelist={["http://*", "https://*"]}
            injectedJavaScriptBeforeContentLoaded={
              injectedJavaScriptBeforeContentLoaded
            }
            onMessage={handleMessage}
            onLoadStart={(event) => {
              // Android also emits this callback for same-document history
              // updates. Those do not replace JS or reset bridge request IDs.
              if (
                event.nativeEvent.loading === false ||
                !isCurrent() ||
                !isAllowedPdfReaderUrl(event.nativeEvent.url, readerUrl)
              )
                return;
              if (!documentLoadStartedRef.current) {
                documentLoadStartedRef.current = true;
                return;
              }
              // A document reload resets all renderer port request IDs. Replace
              // its native lifetime too, rather than reusing the surviving hosts'
              // monotonic counters or admitting late work into the new document.
              aliveRef.current = false;
              readerGenerationRef.current += 1;
              authRecoveryRef.current = null;
              previewActions.retire();
              webViewRef.current?.injectJavaScript(
                buildNativePdfReaderScript({ type: "RETIRE" }, session),
              );
              webViewRef.current?.stopLoading();
              onRestart();
            }}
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
            setSupportMultipleWindows={false}
            allowsBackForwardNavigationGestures={false}
            javaScriptEnabled
            domStorageEnabled
            // WebView's default error page prints native URLs and diagnostics.
            // The translated native error overlay below owns recovery instead.
            renderError={() => <View />}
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
              // Android also reports subresource HTTP errors here. PDF/API owners
              // handle those (including a recoverable 401); only a failed reader
              // document above may replace the native shell with an error.
              reportMobileActionFailure(
                {
                  code: "pdf_webview_http_error",
                  status: event.nativeEvent.statusCode,
                },
                {
                  operation: "pdf.reader.webview.resource",
                  severity: "warning",
                },
              );
            }}
          />
        ) : null}
        {loadingToken || ((!readerReady || !pageRendered) && !error) ? (
          <View style={themedStyles.loadingOverlay} pointerEvents="auto">
            <ActivityIndicator color={colors.action.primaryBg} />
            <Text style={themedStyles.loadingText}>
              {t("content:pdf.loading")}
            </Text>
          </View>
        ) : null}
        {preview.data && !error ? (
          <PdfResumePreviewOverlay
            key={preview.data.resourceKey}
            preview={preview.data}
            onError={previewActions.failed}
          />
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
                accessibilityLabel={t("common:actions.retry")}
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
            </View>
          </View>
        ) : null}
      </View>
      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        explanationStore={explanationStore}
        isInspecting={isInspecting}
        onRetryDictionary={retryDictionary}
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
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    paddingHorizontal: 8,
  },
  toolbarButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  toolbarTitleButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  toolbarTitle: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  readerSurface: {
    flex: 1,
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
