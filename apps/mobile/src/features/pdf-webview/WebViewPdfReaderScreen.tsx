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
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { BookOpen, Highlighter, X } from "lucide-react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  getSafeSidePadding,
  isBoundedViewport,
  useMobileWindowFrame,
  useMobileWindowInsets,
} from "../../lib/mobileWindowInsets";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import {
  authFetch,
  authService,
  AuthSessionExpiredError,
  lexicalMasteryApi,
  runWithRequestDeadline,
} from "@noquitlingo/api";
import { useAuthStore } from "@noquitlingo/store";
import { randomUUID } from "expo-crypto";
import {
  DEFAULT_UI_LOCALE,
  isSupportedUiLocale,
  message as describeMessage,
  type MessageDescriptor,
  type SupportedUiLocale,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  parsePdfReaderSession,
  isPdfReaderSessionAdmitted,
  pdfReaderSessionDeadline,
  notifyContentProgressChanged,
  unwrapPdfReaderMessage,
  type PdfReaderSession,
  createPdfPageProgressHost,
  type LookupOrigin,
} from "@noquitlingo/shared";
import {
  createLocalPdfAnnotationsPort,
  createPdfAnnotationsHost,
  getLocalDataRuntime,
  type PdfAnnotationsPort,
} from "@noquitlingo/shared/pdf-annotations";
import {
  createVisualTextRegionActivityContribution,
  pdfActivity,
} from "@noquitlingo/shared/current-activity";

import { DictionaryModal } from "../../components/DictionaryModal";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { lexicalFields } from "@noquitlingo/language-core";
import {
  getMobileClientCache,
  openMobileCacheStorage,
  subscribeMobileCacheStorage,
} from "../../lib/mobileClientCache";
import {
  CacheReadError,
  createPdfReaderCacheHost,
  cacheDomainsForMutation,
  pdfManifestResource,
  PDF_CACHE_BRIDGE_MAX_MESSAGE_CHARS,
} from "@noquitlingo/shared/client-cache";
import { mobilePageProgressStore } from "../../lib/mobilePageProgress";
import { subscribeMobileWifiRecovery } from "../../lib/queryLifecycle";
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
import { readMobilePdfPagePart } from "./mobilePdfPages";
import { onlineManager } from "@tanstack/react-query";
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
  type PdfSelectionHeaderState,
} from "./pdfBridge";
import { pdfReaderBaseUrl, pdfReaderDocumentGuard } from "./pdfWebOrigin";
import { readBundledPdfReader } from "./bundledPdfReader";
import { useFocusedActivitySource } from "../../currentActivity/useFocusedActivitySource";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import { themeVariablesByTheme } from "../../styles/tokens";
import { mobileRoutes } from "../../navigation/routes";

type WebViewPdfReaderScreenProps = {
  itemId: string;
  onReaderUnavailable?: () => void;
};

const selectionColors = ["yellow", "green", "blue", "pink", "purple"] as const;

const createBootstrapScript = (
  accessToken: string | null,
  session: PdfReaderSession,
  locale: SupportedUiLocale,
  colorScheme: "light" | "dark",
) => {
  return `
    (function () {
      if (!(${pdfReaderDocumentGuard(session)}) || window.__noQuitLingoPdfBootstrapped) return;
      window.__noQuitLingoPdfBootstrapped = true;
      window.__noQuitLingoNativePdfBootstrap = ${JSON.stringify({ session, accessToken, colorScheme, locale, nativeSelectionHeader: true })};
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
      // Verifying the same retained owner must not discard an unpainted page
      // and restore the previous bookmark while reconnecting.
      state.retainedLocalAccess || (state.displayUntil ?? 0) > Date.now(),
    ]),
  );
  // The reverse transition still needs a retained session, not the old lease.
  useLayoutEffect(
    () =>
      useAuthStore.subscribe((state, previous) => {
        if (state.retainedLocalAccess && !previous.retainedLocalAccess)
          setGeneration((value) => value + 1);
      }),
    [],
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
  const { colors, colorScheme, themeId } = useMobileTheme();
  const { formatMessage, locale, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const webViewRef = useRef<WebView | null>(null);
  const insets = useMobileWindowInsets();
  const frame = useMobileWindowFrame();
  // Apply the frame and its safe edges in one commit. Native side padding
  // plus an independent Dimensions event can resize the canvas twice.
  const ReaderBounds = Platform.OS === "ios" ? View : SafeAreaView;
  const gutter = Math.max(insets.left, insets.right);
  // On a tablet-size panel with lateral system chrome, keep the PDF column
  // centered and the same width through a quarter turn. WKWebView otherwise
  // presents the old page at the new leading edge until WebKit repaints.
  const columnWidth = Math.min(frame.width, frame.height);
  // The web client hands off its side button once per document. Decide
  // against the taller orientation so turning a phone doesn't move it.
  const toolbarHighlights = isBoundedViewport({
    width: columnWidth,
    height: Math.max(frame.width, frame.height),
  });
  const stableColumn =
    Platform.OS === "ios" && columnWidth >= 600 && !Platform.isPad;
  const pagePadding =
    Platform.OS === "ios"
      ? {
          // Flex can resize WKWebView with the old axis's padding before the
          // provider commits. Bind both dimensions to that same measurement.
          flex: 0,
          alignSelf: "center" as const,
          width: frame.width,
          height: frame.height,
          paddingTop: insets.top,
          paddingBottom: isBoundedViewport(frame) ? insets.bottom : 0,
          ...(frame.width > frame.height
            ? { paddingHorizontal: gutter }
            : getSafeSidePadding(insets)),
        }
      : undefined;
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
  const bridgeStartedRef = useRef(false);
  const [readerHtml, setReaderHtml] = useState<string | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [loadingToken, setLoadingToken] = useState(true);
  const [readerReady, setReaderReady] = useState(false);
  const [highlightsInToolbar, setHighlightsInToolbar] = useState(false);
  const [readerTitle, setReaderTitle] = useState("");
  const [documentRevision, setDocumentRevision] = useState<string>();
  const [contentLanguage, setContentLanguage] = useState<string>();
  const [selectionHeader, setSelectionHeader] =
    useState<PdfSelectionHeaderState | null>(null);
  const [paletteSelectionId, setPaletteSelectionId] = useState<number | null>(
    null,
  );
  const [pageRendered, setPageRendered] = useState(false);
  const [offlinePage, setOfflinePage] = useState(false);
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
    contextualLookupSession,
    aiConversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    recordLookupInteraction,
    addToReview,
    learningLanguage: lookupLanguage,
  } = useWordExplainer({ contentLanguage, contentRevision: documentRevision });
  const lookupPage = contextualLookupSession?.context.selection.page_index;
  const lookupOnPage = Boolean(selectedWord && lookupPage === pageIndex);
  const nativeSelection = selectionHeader ? focusedRegionText : undefined;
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
            title: readerTitle || t("content:pdf.title"),
            priority: 50,
            resource: {
              learningLanguage: lookupLanguage,
              type: "pdf",
              id: sourceId,
              title: readerTitle || undefined,
              revision: documentRevision,
            },
            pageIndex,
            regionText: lookupOnPage ? currentSentenceContext : nativeSelection,
            selectedLookup:
              lookupOnPage && selectedWord
                ? {
                    term: selectedWord,
                    sentenceText: currentSentenceContext,
                    sourceId,
                  }
                : nativeSelection
                  ? { term: nativeSelection, sourceId }
                  : undefined,
          })
        : null,
    [
      lookupLanguage,
      currentSentenceContext,
      documentRevision,
      lookupOnPage,
      nativeSelection,
      pageIndex,
      locale,
      readerTitle,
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
          signature: `${sourceId}:${documentRevision || ""}:${readerTitle}:${pageIndex}:${lookupOnPage ? `${selectedWord}:${currentSentenceContext}` : ""}:${nativeSelection || ""}`,
        }
      : null,
  );

  const isDevelopmentBuild = typeof __DEV__ !== "undefined" ? __DEV__ : false;
  const readerUrl = session ? pdfReaderBaseUrl(session, itemId) : "";
  const readerSource = useMemo(
    () =>
      readerHtml && readerUrl ? { html: readerHtml, baseUrl: readerUrl } : null,
    [readerHtml, readerUrl],
  );
  const readerLocale = isSupportedUiLocale(locale) ? locale : DEFAULT_UI_LOCALE;
  const injectedJavaScript = useMemo(
    () =>
      session
        ? createBootstrapScript(accessToken, session, readerLocale, colorScheme)
        : undefined,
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
    setHighlightsInToolbar(false);
    setReaderTitle("");
    setDocumentRevision(undefined);
    setContentLanguage(undefined);
    setFocusedRegionText("");
    setSelectionHeader(null);
    setPaletteSelectionId(null);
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
      readPagePart: (revision, pageIndex, offset) =>
        readMobilePdfPagePart(session, revision, pageIndex, offset),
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
      getManifest: async (revision, signal) => {
        const canRead = () => isCurrent() && !signal.aborted;
        let manifest = await host.restoreManifest("en-US");
        // The renderer can display the directory before its detached cache
        // write lands. Recheck the admitted cache once before asking the server.
        if (manifest?.metadata.document_revision !== revision && canRead())
          manifest = await host.restoreManifest("en-US");
        if (manifest?.metadata.document_revision !== revision) {
          if (!canRead() || !accessTokenRef.current) return null;
          try {
            const result = await pdfManifestResource(
              (path, init) => authFetch(path, { ...init, isCurrent: canRead }),
              session.sourceId,
              "en-US",
            ).fetch({ signal, validators: {} });
            manifest = result.status === "modified" ? result.data : null;
          } catch (error) {
            if (error instanceof CacheReadError && canRead()) {
              const code = error.code;
              if (
                code === "unauthorized" ||
                code === "forbidden" ||
                code === "not-found"
              ) {
                void cache.invalidateScope(
                  session.scope,
                  ["visual-content"],
                  code,
                );
                throw Object.assign(new Error("restricted"), {
                  code: "restricted",
                });
              }
              if (code === "revision-changed")
                throw Object.assign(new Error("conflict"), {
                  code: "conflict",
                });
              if (code === "invalid-response")
                throw Object.assign(new Error("invalid-data"), {
                  code: "invalid-data",
                });
            }
            throw error;
          }
        }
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

  useEffect(() => {
    if (!readerReady) return;
    const update = (online: boolean) =>
      sendToReader({ type: "PDF_CONNECTIVITY", online });
    if (!onlineManager.isOnline()) update(false);
    return onlineManager.subscribe(update);
  }, [readerReady, sendToReader]);

  useEffect(() => {
    if (!readerReady || !offlinePage || error) return;
    // Only a reader showing retained pages or a miss needs another attempt.
    // Use the in-place reconnect path, not a shell reload or a bookmark reset.
    return subscribeMobileWifiRecovery(() =>
      sendToReader({ type: "PDF_CONNECTIVITY", online: true }),
    );
  }, [readerReady, offlinePage, error, sendToReader]);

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

  useEffect(() => {
    if (highlightsInToolbar && readerReady) {
      sendToReader({ type: "PDF_HIGHLIGHTS", action: "attach" });
    }
  }, [highlightsInToolbar, readerReady, sendToReader]);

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

      setError(describeMessage("content:pdf.couldNotOpenTitle"));
      setReaderReady(true);
    },
    [isCurrent, isDevelopmentBuild, onReaderUnavailable, requestVisualFallback],
  );

  useEffect(() => {
    if (!session || !readerUrl || !isCurrent()) return;
    let live = true;
    void readBundledPdfReader()
      .then((html) => {
        if (live && isCurrent())
          setReaderHtml(html.replace("__PDF_HOST__", session.id));
      })
      .catch(() => {
        if (live)
          handleReaderShellFailure({ code: "pdf_reader_asset_unavailable" });
      });
    return () => {
      live = false;
    };
  }, [session, readerUrl, isCurrent, handleReaderShellFailure]);

  useEffect(() => {
    if (!readerSource || loadingToken || error) return;
    // A WebView can report a successful load even when module evaluation or
    // bootstrap failed. Bound that case, not the first network or canvas paint.
    const timer = setTimeout(() => {
      if (!bridgeStartedRef.current && isCurrent()) {
        setReaderHtml(null);
        handleReaderShellFailure({ code: "pdf_reader_bootstrap_failed" });
      }
    }, 15_000);
    return () => clearTimeout(timer);
  }, [readerSource, loadingToken, error, isCurrent, handleReaderShellFailure]);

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
      if (!isCurrent()) return false;
      await lexicalMasteryApi.set({
        ...lexicalFields(word, lookupLanguage),
        text: word,
        mastered: true,
      });
      if (!isCurrent()) return false;
      playMobileHaptic("confirm", isCurrent);
      recordLookupInteraction({
        type: "vocabulary_mastery_changed",
        mastered: true,
      });
      return true;
    },
    [isCurrent, recordLookupInteraction, lookupLanguage],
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

  const restartDocument = useCallback(() => {
    if (!session || !isCurrent()) return;
    aliveRef.current = false;
    readerGenerationRef.current += 1;
    authRecoveryRef.current = null;
    previewActions.retire();
    webViewRef.current?.injectJavaScript(
      buildNativePdfReaderScript({ type: "RETIRE" }, session),
    );
    webViewRef.current?.stopLoading();
    onRestart();
  }, [isCurrent, onRestart, previewActions, session]);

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
      if (!payload) return;
      bridgeStartedRef.current = true;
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
        case "PDF_RELOAD":
          restartDocument();
          break;
        case "PDF_AUTH_REQUIRED":
          void recoverReaderAuthentication(message.requestId);
          break;
        case "PDF_OFFLINE_PAGE":
          previewActions.showOfflinePage();
          setOfflinePage(true);
          setPageRendered(message.readable);
          break;
        case "PDF_PAGE_RENDERED":
          setOfflinePage(false);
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
          setHighlightsInToolbar(
            toolbarHighlights && message.supportsHighlightsToolbar === true,
          );
          previewActions.ready(message.documentRevision, message.pageCount);
          setDocumentRevision(message.documentRevision);
          setContentLanguage(message.contentLanguage);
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
        case "PDF_SELECTION_HEADER":
          setSelectionHeader(message.selection);
          setPaletteSelectionId((id) =>
            message.selection?.canHighlight && message.selection.id === id
              ? id
              : null,
          );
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
      restartDocument,
      recordActiveLearning,
      recordReadingInteraction,
      sourceId,
      session,
      isCurrent,
      readerUrl,
      cache,
      previewActions,
      toolbarHighlights,
    ],
  );

  const failure =
    itemId && (!session || readerUrl)
      ? error
      : describeMessage("content:pdf.unavailableShort");
  const selection = !failure && pageRendered ? selectionHeader : null;
  const showPalette =
    selection?.canHighlight && paletteSelectionId === selection.id;

  return (
    <ReaderBounds
      style={[themedStyles.container, pagePadding]}
      {...(Platform.OS !== "ios" && {
        edges: ["top", "left", "right"] as const,
      })}
    >
      <View style={themedStyles.toolbar}>
        <HeaderBackButton
          testID="native-pdf-back"
          accessibilityLabel={t("common:actions.back")}
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace(mobileRoutes.tabLibrary() as never);
          }}
        />
        {!showPalette ? (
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
        ) : null}
        {highlightsInToolbar && pageRendered && !failure && !selection ? (
          <StyledPressable
            testID="native-pdf-highlights"
            accessibilityRole="button"
            accessibilityLabel={t("content:pdf.highlights")}
            onPress={() =>
              sendToReader({ type: "PDF_HIGHLIGHTS", action: "toggle" })
            }
            style={({ pressed }) => [
              themedStyles.selectionAction,
              pressed && themedStyles.selectionActionPressed,
            ]}
          >
            <Highlighter color={colors.text.primary} size={20} />
          </StyledPressable>
        ) : null}
        {selection ? (
          <View
            style={themedStyles.selectionActions}
            testID="native-pdf-selection-actions"
          >
            {showPalette ? (
              selectionColors.map((color) => (
                <StyledPressable
                  key={color}
                  accessibilityRole="button"
                  accessibilityLabel={t("content:pdf.highlightColor", {
                    color: t(`content:pdf.colors.${color}`),
                  })}
                  onPress={() =>
                    sendToReader({
                      type: "PDF_SELECTION_ACTION",
                      selectionId: selection.id,
                      action: "highlight",
                      color,
                    })
                  }
                  style={({ pressed }) => [
                    themedStyles.selectionAction,
                    pressed && themedStyles.selectionActionPressed,
                  ]}
                >
                  <View
                    style={[
                      themedStyles.selectionSwatch,
                      {
                        backgroundColor: String(
                          themeVariablesByTheme[themeId][
                            `--component-reader-pdfHighlight-${color}-swatch`
                          ],
                        ),
                      },
                    ]}
                  />
                </StyledPressable>
              ))
            ) : (
              <>
                {selection.canLookup ? (
                  <StyledPressable
                    accessibilityRole="button"
                    accessibilityLabel={t("content:pdf.lookupSelection")}
                    onPress={() =>
                      sendToReader({
                        type: "PDF_SELECTION_ACTION",
                        selectionId: selection.id,
                        action: "lookup",
                      })
                    }
                    style={({ pressed }) => [
                      themedStyles.selectionAction,
                      pressed && themedStyles.selectionActionPressed,
                    ]}
                  >
                    <BookOpen color={colors.text.primary} size={20} />
                  </StyledPressable>
                ) : null}
                {selection.canHighlight ? (
                  <StyledPressable
                    accessibilityRole="button"
                    accessibilityLabel={t("content:pdf.highlight")}
                    onPress={() => setPaletteSelectionId(selection.id)}
                    style={({ pressed }) => [
                      themedStyles.selectionAction,
                      pressed && themedStyles.selectionActionPressed,
                    ]}
                  >
                    <Highlighter color={colors.text.primary} size={20} />
                  </StyledPressable>
                ) : null}
              </>
            )}
            <StyledPressable
              accessibilityRole="button"
              accessibilityLabel={t("common:actions.clear")}
              onPress={() =>
                sendToReader({
                  type: "PDF_SELECTION_ACTION",
                  selectionId: selection.id,
                  action: "clear",
                })
              }
              style={({ pressed }) => [
                themedStyles.selectionAction,
                pressed && themedStyles.selectionActionPressed,
              ]}
            >
              <X color={colors.text.secondary} size={20} />
            </StyledPressable>
          </View>
        ) : null}
      </View>
      <View
        style={[
          themedStyles.readerSurface,
          stableColumn && {
            width: "100%",
            maxWidth: columnWidth,
            alignSelf: "center",
          },
        ]}
      >
        {readerSource &&
        !loadingToken &&
        session &&
        (accessToken || session.version === 2) &&
        isCurrent() ? (
          <WebView
            ref={webViewRef}
            source={readerSource}
            style={themedStyles.webView}
            // RN WebView opens non-whitelisted schemes with OS Linking before
            // our callback. Send *every* scheme to the deny-by-default guard.
            originWhitelist={["*"]}
            // Document-end injection lets us verify the local lifetime marker
            // before handing over a bearer. Never inject into a remote page.
            injectedJavaScript={injectedJavaScript}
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
              restartDocument();
            }}
            onShouldStartLoadWithRequest={(request) => {
              if (!isCurrent()) return false;
              const allowed =
                request.isTopFrame !== false &&
                isAllowedPdfReaderUrl(request.url, readerUrl);
              // Only admit the original static HTML load, never a navigation
              // to the logical URL. Explicit reloads use a scoped PDF_RELOAD.
              if (
                allowed &&
                (documentLoadStartedRef.current || bridgeStartedRef.current)
              )
                return false;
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
            onOpenWindow={() => {
              // Never open links outside the reader.
            }}
            javaScriptCanOpenWindowsAutomatically={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            thirdPartyCookiesEnabled={false}
            mixedContentMode="never"
            allowsBackForwardNavigationGestures={false}
            javaScriptEnabled
            domStorageEnabled={false}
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
              setError(describeMessage("content:pdf.couldNotOpenTitle"));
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
        {!failure &&
        !preview.data &&
        (loadingToken || !readerReady || (!pageRendered && !offlinePage)) ? (
          <View style={themedStyles.loadingOverlay} pointerEvents="auto">
            <ActivityIndicator color={colors.action.primaryBg} />
            <Text style={themedStyles.loadingText}>
              {t("content:pdf.loading")}
            </Text>
          </View>
        ) : null}
        {preview.data && !failure ? (
          <PdfResumePreviewOverlay
            key={preview.data.resourceKey}
            preview={preview.data}
            onError={previewActions.failed}
          />
        ) : null}
        {failure ? (
          <View style={themedStyles.loadingOverlay} pointerEvents="auto">
            <ReadFailureRow
              variant="screen"
              message={formatMessage(failure)}
              onRetry={itemId ? retryReader : undefined}
              retryAccessibilityLabel={t("content:pdf.reloadReader")}
            />
            {itemId && onReaderUnavailable ? (
              <StyledPressable
                accessibilityRole="button"
                onPress={requestVisualFallback}
                style={({ pressed }) => [
                  themedStyles.fallbackButton,
                  pressed && themedStyles.fallbackPressed,
                ]}
              >
                <Text style={themedStyles.fallbackLabel}>
                  {t("content:pdf.useVisualReader")}
                </Text>
              </StyledPressable>
            ) : null}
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
        onExplainStyle={changeExplainStyle}
        onMarkAsKnown={markDictionaryTermKnown}
        onAddToReview={addToReview}
        onLookupInteraction={recordLookupInteraction}
        onLookupTerm={(term, origin) =>
          openPdfLookup(term, currentSentenceContext || term, pageIndex, origin)
        }
        currentSentenceContext={currentSentenceContext}
        lookupSourceMeta={{ sourceType: "pdf", sourceId }}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={aiConversation}
      />
    </ReaderBounds>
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
  selectionActions: {
    marginStart: "auto",
    flexDirection: "row",
  },
  selectionAction: {
    width: 44,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
  },
  selectionActionPressed: {
    backgroundColor: colors.action.ghostBgHover,
  },
  selectionSwatch: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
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
  fallbackButton: {
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  fallbackPressed: { opacity: 0.55 },
  fallbackLabel: {
    color: colors.text.secondary,
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
    textDecorationLine: "underline",
  },
}));
