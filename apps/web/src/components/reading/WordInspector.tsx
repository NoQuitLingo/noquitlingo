import {
  memo,
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useRef,
  useCallback,
} from "react";
import type { ReactElement, ReactNode } from "react";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  Volume2,
  Download,
  RefreshCw,
  X,
  Plus,
  FileText,
  Image as ImageIcon,
  Loader2,
  AlertTriangle,
  Check,
  BookOpen,
  Languages,
  Mic,
  Calendar,
  Puzzle,
} from "lucide-react";
import DictionaryResults from "../aui/DictionaryResults";
import DangerousHtml from "../Dictionary/DangerousHtml";
import { DeviceDictionaryBody } from "../Dictionary/DeviceDictionaryBody";
import type {
  DictionaryHtmlBody,
  DictionarySourceRef,
} from "@lumoralingo/shared/local-dictionaries";
import {
  useLookupReviewToggle,
  type ContextualLookupConversationViewModel,
  type InspectorData as SharedInspectorData,
  type LookupObservationDetail,
  type LookupOrigin,
  type LookupReviewAction,
  type useSentenceHelp,
} from "@lumoralingo/shared";
import { getWordContexts, getWordUsages } from "../../api/client";
import { WORD_INSPECTOR_Z_CLASS } from "./reviewState";
import {
  scheduleWordInspectorBackgroundFetch,
  shouldStartWordInspectorBackgroundFetch,
} from "./wordInspectorBackgroundFetch";
import {
  ContextualLookupComposer,
  ContextualLookupConversation,
  type ContextualLookupConversationHandle,
} from "./ContextualLookupConversation";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { ReviewHelpDisclosure } from "./ReviewHelpDisclosure";
import { useHighlightState } from "../../hooks/useHighlightState";
import { useModalFocus } from "../../hooks/useModalFocus";
import { useProtectedGeneratedImageUrl } from "../../hooks/useProtectedGeneratedImageUrl";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { ToastNotice, useOptionalToast } from "../ui/Toast";
import { useLookupPronunciation } from "../../hooks/useLookupPronunciation";
import {
  isNanoPreparing,
  nanoPreparationMessage,
} from "@lumoralingo/shared/speech/nano/preparation";
import { useOptionalGlobalState } from "../../context/GlobalContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";

type ActiveTab = string;

interface DictionarySourcePayload {
  found?: boolean;
  entries?: unknown[];
  entry?: unknown;
  sourceId?: string;
  displayName?: string;
  source?: DictionarySourceRef;
  revision?: string;
  body?: DictionaryHtmlBody | { kind: "structured"; entries: unknown[] };
  status?: "pending" | "found" | "not-found" | "unavailable" | "error";
}

interface InspectorData extends Pick<SharedInspectorData, "lookupOwnership"> {
  word?: string;
  lookupPolicy?: "local-only" | "selected-online";
  preferredSourceId?: string;
  found?: boolean;
  sources?: DictionarySourcePayload[];
  dictionaryState?: "ready" | "unconfigured" | "invalid" | "unavailable";
  refreshFailed?: boolean;
}

function sourceReadFailed(source?: DictionarySourcePayload) {
  return source?.status === "unavailable" || source?.status === "error";
}

export function DictionaryReadFailureNotice({
  onRetry,
}: {
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  const dismiss = useCallback(() => {
    const notice = noticeRef.current;
    if (notice?.contains(document.activeElement)) {
      notice
        .closest<HTMLElement>('[role="dialog"]')
        ?.focus({ preventScroll: true });
    }
    setDismissed(true);
  }, []);
  if (dismissed) return null;
  return (
    <div ref={noticeRef} className="contents">
      <ToastNotice
        message={t("dictionary:cache.readFailed")}
        type="error"
        onDismiss={dismiss}
        action={
          onRetry && {
            kind: "retry",
            label: t("common:actions.retry"),
            onClick: () => {
              dismiss();
              onRetry();
            },
          }
        }
      />
    </div>
  );
}

interface HistoryItem {
  id?: number;
  source_type: string;
  source_id?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
  source_label?: string | null;
  created_at: string;
  context_sentence: string;
}

const getHistorySourceTitles = (
  item: HistoryItem,
  unknownSource: string,
  compare: (left: string, right: string) => number,
) => {
  const sourceTitle = item.source_title?.trim() || null;
  const chapterTitle = item.chapter_title?.trim() || null;
  const primaryTitle =
    sourceTitle ||
    chapterTitle ||
    item.source_label?.trim() ||
    item.source_id?.trim() ||
    unknownSource;
  const secondaryTitle =
    sourceTitle && chapterTitle && compare(sourceTitle, chapterTitle) !== 0
      ? chapterTitle
      : null;

  return { primaryTitle, secondaryTitle };
};

const getHistorySourceIcon = (sourceType: string) => {
  const normalizedSourceType = sourceType.toLowerCase();
  if (normalizedSourceType.includes("epub")) return BookOpen;
  if (normalizedSourceType.includes("podcast")) return Mic;
  if (normalizedSourceType.includes("browser_extension")) return Puzzle;
  return FileText;
};

interface WordInspectorProps {
  selectedWord: string | null;
  inspectorData: InspectorData | unknown;
  isInspecting: boolean;
  onRetryDictionary?: () => void;
  onClose: () => void;
  closeOnFocusOnly?: boolean;
  meaningExposureKey?: string;
  onMeaningExposure?: (
    word: string,
    sentence: string | null,
    kind: "full_meaning" | "follow_up",
    eventId: string,
  ) => Promise<boolean>;
  autoPronounce?: boolean;
  onPronunciationStarted?: (text: string, trigger: "explicit" | "auto") => void;
  onMarkAsKnown: LookupReviewAction;
  onAddToReview?: LookupReviewAction;
  onLookupInteraction?: (
    detail: Extract<
      LookupObservationDetail,
      { type: "pronunciation_requested" } | { type: "section_viewed" }
    >,
  ) => void;
  onLookupTerm?: (term: string, origin?: LookupOrigin) => void;
  currentSentenceContext: string | null;
  contextExplanation?: string;
  explanationResponseId?: string | null;
  isExplaining?: boolean;
  onExplainStyle?: (style: string) => void;
  currentStyle?: string;
  generatedImage?: string | null;
  isGeneratingImage?: boolean;
  canGenerateImage?: boolean;
  onGenerateImage?: () => void;
  onUserActivity?: () => void;
  lookupSourceMeta?: {
    sourceType?: string;
    sourceId?: string | null;
    sourceTitle?: string | null;
    chapterTitle?: string | null;
  };
  reserveReviewSidebarSpace?: boolean;
  showVocabularyActions?: boolean;
  contextualLookupSessionKey?: string | null;
  conversation?: ContextualLookupConversationViewModel;
  /** Bundled definitions, independent of the live lookup. */
  practice?: { promptId: string };
}

const practiceTargetClass =
  "ring-2 ring-category-reading-border ring-offset-2 ring-offset-surface-canvas";

const markdownComponents: Record<
  string,
  ({ children }: { children?: ReactNode }) => ReactElement
> = {
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  h2: ({ children }) => (
    <h2 className="text-sm font-bold text-action-primary-bg uppercase tracking-wider mt-3 mb-1 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-xs font-bold text-status-warning-fg uppercase tracking-wider mt-2 mb-1">
      {children}
    </h3>
  ),
  ul: ({ children }) => (
    <ul className="mb-2 list-disc space-y-1 ps-4">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-2 list-decimal space-y-1 ps-4">{children}</ol>
  ),
  li: ({ children }) => (
    <li className="ps-1 marker:text-action-primary-bg">{children}</li>
  ),
  strong: ({ children }) => (
    <strong className="text-action-primary-bg font-bold">{children}</strong>
  ),
  em: ({ children }) => (
    <em className="text-status-warning-fg not-italic">{children}</em>
  ),
  code: ({ children }) => (
    <code className="bg-surface-raised px-1 rounded text-action-primary-bg font-mono text-xs">
      {children}
    </code>
  ),
};

function WordInspectorFrame({
  label,
  closeLabel,
  header,
  onClose,
  onUserActivity,
  reserveReviewSidebarSpace,
  htmlActive,
  closePromptId,
  closeOnFocusOnly = false,
  notice,
  children,
}: {
  label: string;
  closeLabel: string;
  header: ReactNode;
  onClose: () => void;
  onUserActivity?: () => void;
  reserveReviewSidebarSpace?: boolean;
  htmlActive?: boolean;
  closePromptId?: string;
  closeOnFocusOnly?: boolean;
  notice?: ReactNode;
  children: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  // The sample inspector must leave the guide's toolbar reachable.
  const isPractice = Boolean(closePromptId);
  // The live Desktop dialog can dismiss on Escape or outside clicks. Keep a
  // text close action available to assistive tech and visible on focus.
  const showCloseIcon = isPractice || !closeOnFocusOnly;
  const dialogRef = useModalFocus<HTMLDivElement>({
    open: !isPractice,
    onClose,
    focusContainerOnOpen: true,
  });
  useLayoutEffect(() => {
    if (isPractice) closeRef.current?.focus({ preventScroll: true });
  }, [isPractice]);
  return (
    <div
      className={`fixed inset-0 ${WORD_INSPECTOR_Z_CLASS} pointer-events-none flex flex-col justify-end [--word-inspector-width:420px] md:justify-center md:items-end md:pe-8 ${
        reserveReviewSidebarSpace ? "lg:ps-[calc(18rem+2rem)]" : ""
      }`}
    >
      {!isPractice && (
        <div
          aria-hidden="true"
          className="pointer-events-auto absolute inset-0 bg-action-primary-bg/70 backdrop-blur-sm md:bg-transparent md:backdrop-blur-none"
          onClick={onClose}
        />
      )}

      <div
        ref={dialogRef}
        data-word-inspector
        role="dialog"
        aria-modal={isPractice ? undefined : true}
        aria-label={label}
        tabIndex={-1}
        className="relative w-full focus:outline-none md:w-[var(--word-inspector-width)]"
        onPointerDown={onUserActivity}
        onClick={onUserActivity}
        onKeyDown={onUserActivity}
      >
        <div
          style={
            htmlActive
              ? {
                  height:
                    "min(85dvh, calc(100dvh - var(--lumoralingo-titlebar-height, 0px)))",
                }
              : undefined
          }
          className="pointer-events-auto relative flex max-h-[85vh] flex-col overflow-hidden border-t border-border-default bg-surface-canvas/90 pb-[env(safe-area-inset-bottom)] shadow-2xl shadow-action-primary-bg/30 backdrop-blur-xl animate-in slide-in-from-bottom-10 md:rounded-2xl md:border md:bg-surface-canvas md:pb-0 md:backdrop-blur-none md:slide-in-from-right-10 rtl:md:slide-in-from-left-10"
        >
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-transparent via-action-primary-bg to-transparent opacity-50" />
          <div className="absolute -top-[20%] -right-[20%] w-[60%] h-[40%] bg-action-primary-bg/10 blur-[80px] rounded-full pointer-events-none" />

          <div className="relative z-10 flex shrink-0 items-center justify-between gap-2 border-b border-border-default bg-surface-raised/60 p-5">
            {header}
            <button
              ref={closeRef}
              type="button"
              aria-label={closeLabel}
              aria-describedby={closePromptId}
              onClick={onClose}
              className={
                showCloseIcon
                  ? `flex size-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary ${closePromptId ? practiceTargetClass : ""}`
                  : "sr-only focus:not-sr-only focus:shrink-0 focus:rounded-lg focus:px-2 focus:py-1.5 focus:text-sm focus:ring-2 focus:ring-focus-ring"
              }
            >
              {showCloseIcon ? (
                <X aria-hidden="true" className="size-5" />
              ) : (
                closeLabel
              )}
            </button>
          </div>

          {children}
        </div>
        {notice ? (
          <div className="fixed inset-x-4 top-[calc(max(env(safe-area-inset-top,0px),var(--lumoralingo-titlebar-height,0px))+1rem)] z-20 flex justify-center md:inset-x-auto md:top-auto md:bottom-[calc(1.5rem+max(var(--app-player-notice-clearance,0px),var(--app-reader-notice-clearance,0px))+var(--app-upload-notice-clearance,0px))] md:end-[calc(var(--word-inspector-width)+3rem)] md:max-w-[calc(100vw-var(--word-inspector-width)-4rem)]">
            {notice}
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface ReviewToggleProps {
  term: string;
  onAddToReview: LookupReviewAction;
  onMarkAsKnown: LookupReviewAction;
}

function WordInspectorReviewToggle({
  term,
  onAddToReview,
  onMarkAsKnown,
}: ReviewToggleProps) {
  const { t, formatMessage } = useI18n();
  const toast = useOptionalToast();
  const highlights = useHighlightState();
  const { action, pending, press } = useLookupReviewToggle({
    term,
    highlights,
    onAddToReview,
    onMarkAsKnown,
    onError: (error, attemptedAction) => {
      const adding = attemptedAction === "add";
      const feedback = resolveWebActionFailure(
        error,
        {
          messageDescriptor: message(
            adding
              ? "learning:sentenceStudy.errors.wordNotAddedMessage"
              : "reading:feedback.wordNotKnownMessage",
          ),
        },
        {
          operation: adding ? "lookup.review.add" : "lookup.review.mark_known",
        },
      );
      toast?.addToast(formatMessage(feedback.messageDescriptor), "error");
    },
  });
  const markKnown = action === "mark-known";
  const label = t(
    markKnown
      ? "dictionary:actions.markKnown"
      : "dictionary:actions.addToReview",
  );
  const Icon = pending ? Loader2 : markKnown ? Check : Plus;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-busy={pending}
      aria-disabled={pending}
      onClick={() => {
        if (!pending) void press();
      }}
      className={`flex size-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-raisedHover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action-primary-bg aria-disabled:cursor-wait aria-disabled:opacity-60 ${markKnown ? "text-action-primary-bg" : "text-text-secondary"}`}
    >
      <Icon
        aria-hidden="true"
        className={
          pending
            ? "size-5 animate-spin motion-reduce:animate-none"
            : markKnown
              ? "size-[18px]"
              : "size-5"
        }
      />
    </button>
  );
}

function LookupExplanationCard({
  text,
  isStreaming,
  revealKey,
  currentStyle,
  onExplainStyle,
  children,
}: {
  text: string;
  isStreaming: boolean;
  revealKey: string;
  currentStyle: string;
  onExplainStyle: (style: "simple" | "deep") => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="mx-4 mt-4 mb-2 rounded-xl border border-border-default bg-surface-raised/40 p-4">
      <div className="text-sm leading-relaxed text-text-secondary font-sans">
        {text ? (
          <StreamingMarkdown
            components={markdownComponents}
            isStreaming={isStreaming}
            revealKey={revealKey}
          >
            {text}
          </StreamingMarkdown>
        ) : (
          t("dictionary:status.analyzing")
        )}
      </div>
      {children}
      {/* Only explicit questions create conversation turns. */}
      {!isStreaming && text && (
        <div className="mt-4 flex gap-2 border-t border-border-default pt-3">
          {currentStyle !== "simple" && (
            <button
              type="button"
              onClick={() => onExplainStyle("simple")}
              className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-text-secondary/25 py-2 font-mono text-[10px] font-bold uppercase text-text-secondary transition-colors hover:bg-surface-raisedHover/35 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <BookOpen className="h-3 w-3" />
              <span>{t("learning:dictionary.actions.simpler")}</span>
            </button>
          )}
          {currentStyle !== "deep" && (
            <button
              type="button"
              onClick={() => onExplainStyle("deep")}
              className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-status-warning-fg/20 py-2 font-mono text-[10px] font-bold uppercase text-status-warning-fg transition-colors hover:bg-status-warning-fg/10 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Languages className="h-3 w-3" />
              <span>{t("learning:dictionary.actions.goDeeper")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// Streaming explanation chunks should not repeatedly rebuild the much larger
// static dictionary result tree.
const MemoizedDictionaryResults = memo(DictionaryResults);

/**
 * Word Inspector Panel - Shows dictionary definition for selected word
 * Optionally shows streaming LLM context explanation
 */
const LexicalWordInspector = ({
  selectedWord,
  inspectorData,
  isInspecting,
  onRetryDictionary,
  onClose,
  closeOnFocusOnly,
  onMeaningExposure,
  meaningExposureKey,
  autoPronounce = false,
  onPronunciationStarted,
  onMarkAsKnown,
  onAddToReview,
  onLookupInteraction,
  onLookupTerm,
  // Context for history updates
  currentSentenceContext,
  // New props for streaming context explanation
  contextExplanation = "",
  explanationResponseId,
  isExplaining = false,
  onExplainStyle = () => {}, // Handle style change request
  currentStyle = "default", // default, simple, deep
  // Image generation props
  generatedImage = null,
  isGeneratingImage = false,
  canGenerateImage = false,
  onGenerateImage = () => {},
  onUserActivity,
  lookupSourceMeta,
  reserveReviewSidebarSpace = false,
  showVocabularyActions = true,
  contextualLookupSessionKey = null,
  conversation,
  practice,
}: WordInspectorProps) => {
  const { t, formatter, formatMessage } = useI18n();
  const toast = useOptionalToast();
  const globalSettings = useOptionalGlobalState()?.state.settings;
  const desktop = useOptionalDesktopRuntime();
  const typedInspectorData = (inspectorData || null) as InspectorData | null;
  const localOnly =
    Boolean(practice) || typedInspectorData?.lookupPolicy === "local-only";
  const localDesktopImages =
    !practice && desktop?.desktopRuntimeMode === "local-only";
  const disclosureIdentity = JSON.stringify([
    meaningExposureKey,
    contextualLookupSessionKey,
    selectedWord,
    currentSentenceContext,
  ]);
  // Each child owns its response's presentation gate. Never cache admission
  // for the whole lookup: another source/document/generation is another reveal.
  const beforeMeaning = useCallback(
    (eventId: string) =>
      onMeaningExposure && selectedWord
        ? onMeaningExposure(
            selectedWord,
            currentSentenceContext,
            "full_meaning",
            eventId,
          )
        : Promise.resolve(false),
    [onMeaningExposure, selectedWord, currentSentenceContext],
  );
  const beforeFollowUp = useCallback(
    (eventId: string) =>
      onMeaningExposure && selectedWord
        ? onMeaningExposure(
            selectedWord,
            currentSentenceContext,
            "follow_up",
            eventId,
          )
        : Promise.resolve(false),
    [onMeaningExposure, selectedWord, currentSentenceContext],
  );
  const explanationIdentity = explanationResponseId
    ? JSON.stringify([disclosureIdentity, "explanation", explanationResponseId])
    : null;
  const [dictionaryScrollOffsets] = useState(() => new Map<string, number>());
  const [linkedExplanationOwner, setLinkedExplanationOwner] = useState<
    string | null
  >(null);
  const protectedImage = useProtectedGeneratedImageUrl(
    !localDesktopImages && !localOnly && selectedWord && !isGeneratingImage
      ? generatedImage
      : null,
    localDesktopImages && selectedWord && currentSentenceContext
      ? { word: selectedWord, sentence: currentSentenceContext }
      : null,
  );
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const conversationAnchorRef = useRef<HTMLDivElement>(null);
  const conversationHandleRef =
    useRef<ContextualLookupConversationHandle>(null);
  const backgroundFetchKeyRef = useRef<string | null>(null);
  const latestConversationUserMessageId = conversation?.data.messages
    .slice()
    .reverse()
    .find((message) => message.role === "user")?.id;
  const previousConversationStateRef = useRef({
    sessionKey: contextualLookupSessionKey,
    latestUserMessageId: latestConversationUserMessageId,
  });
  const hasInspectorData = typedInspectorData !== null;
  const dictionaryUnavailable = Boolean(
    typedInspectorData?.dictionaryState &&
    typedInspectorData.dictionaryState !== "unavailable" &&
    typedInspectorData.dictionaryState !== "ready",
  );
  const dictionaryTabs = useMemo(() => {
    const explicitSources = (typedInspectorData?.sources || [])
      .filter(
        (source) =>
          source?.found ||
          source?.source?.origin === "device" ||
          ["pending", "unavailable", "error"].includes(source?.status || ""),
      )
      .map((source, index) => ({
        key: `source:${source.sourceId || source.displayName || index}`,
        label:
          source.displayName ||
          source.sourceId ||
          t("dictionary:sources.numbered", {
            formattedNumber: formatter.formatNumber(index + 1),
          }),
        entries: (source.entries ||
          (source.entry ? [source.entry] : [])) as never[],
        payload: source,
      }))
      .filter(
        (source) =>
          source.entries.length > 0 ||
          source.payload.source?.origin === "device" ||
          Boolean(source.payload.status),
      );

    if (explicitSources.length > 0) {
      return explicitSources;
    }

    return [];
  }, [formatter, t, typedInspectorData]);
  const [tabSelection, setTabSelection] = useState<{
    owner: string;
    tab: ActiveTab;
  } | null>(null);
  const lookupSourceKey = `${lookupSourceMeta?.sourceType || ""}::${lookupSourceMeta?.sourceId || ""}`;
  const tabOwner = JSON.stringify([
    disclosureIdentity,
    lookupSourceKey,
    localOnly,
  ]);
  const [historyResult, setHistoryResult] = useState<{
    owner: string;
    items: HistoryItem[];
  } | null>(null);
  const admittedHistory =
    !localOnly && historyResult?.owner === tabOwner ? historyResult : null;
  const history = admittedHistory?.items ?? [];
  // The request waits for inspection/logging and then for the background slot.
  // Neither gap confirms that this lookup has an empty history.
  const isHistoryLoading = !localOnly && admittedHistory === null;
  const [usages, setUsages] = useState<HistoryItem[]>([]);
  const [isUsagesLoading, setIsUsagesLoading] = useState(false);
  const showUsagesTab = !localOnly && usages.length > 0;
  const [now] = useState(() => Date.now());
  const pronunciationOwner = useMemo(
    () => ({ denied: false }),
    [lookupSourceKey],
  );
  const linkedDictionaryAvailable =
    typeof window !== "undefined" &&
    window.lumoraDesktop?.localDictionaries?.available === true;
  const canPronounceAutomatically =
    globalSettings?.lookupPronunciationSource !== "server" ||
    !linkedDictionaryAvailable ||
    (typedInspectorData?.lookupOwnership === "remote" &&
      !typedInspectorData.preferredSourceId?.startsWith("device:"));
  const pronunciation = useLookupPronunciation({
    automaticOwner: pronunciationOwner,
    text: selectedWord,
    enabled: Boolean(selectedWord) && !localOnly,
    scopeKey: JSON.stringify([
      currentSentenceContext,
      lookupSourceKey,
      contextualLookupSessionKey,
    ]),
    autoPronounce: autoPronounce && canPronounceAutomatically,
    onStarted: onPronunciationStarted,
    source: globalSettings?.lookupPronunciationSource,
    serverProvider: globalSettings?.lookupPronunciationServerProvider,
    clientVoice: globalSettings?.lookupPronunciationClientVoice,
  });
  const announcePronunciationFailure = useEffectEvent(() => {
    toast?.addToast(
      pronunciation.failureDescriptor
        ? formatMessage(pronunciation.failureDescriptor)
        : t("reading:feedback.audioUnavailableMessage"),
      "error",
    );
  });
  useEffect(() => {
    if (pronunciation.failed) announcePronunciationFailure();
  }, [pronunciation.failed]);
  const preparingNano = pronunciation.preparationStatus
    ? isNanoPreparing(pronunciation.preparationStatus)
    : false;
  const needsNanoPreparation = Boolean(
    pronunciation.preparationStatus &&
    pronunciation.preparationStatus !== "ready",
  );
  const preparationLabel = preparingNano
    ? formatMessage(nanoPreparationMessage(pronunciation.preparationStatus!))
    : t(
        pronunciation.preparationStatus === "error"
          ? "settings:lookupPronunciation.preparationRetry"
          : "settings:lookupPronunciation.preparationStart",
      );

  const scrollContentToTop = useCallback(() => {
    const scroller = contentScrollRef.current;
    if (scroller && typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, []);

  const scrollContentToLatestUserTurn = useCallback(() => {
    const scroller = contentScrollRef.current;
    const anchor = conversationAnchorRef.current;
    if (!scroller || !anchor || typeof scroller.scrollTo !== "function") {
      return;
    }

    const latestUserRow = conversationHandleRef.current?.getLatestUserRow();
    let targetTop = anchor.offsetTop;
    if (latestUserRow) {
      let relativeTop = 0;
      let current: HTMLElement | null = latestUserRow;
      while (current && current !== scroller) {
        relativeTop += current.offsetTop;
        current = current.offsetParent as HTMLElement | null;
      }
      targetTop =
        current === scroller
          ? relativeTop
          : anchor.offsetTop + latestUserRow.offsetTop;
    }

    scroller.scrollTo({
      top: Math.max(0, targetTop),
      behavior: "smooth",
    });
  }, []);

  useEffect(() => {
    const previous = previousConversationStateRef.current;
    const sessionChanged = previous.sessionKey !== contextualLookupSessionKey;
    const shouldScroll =
      !sessionChanged &&
      Boolean(latestConversationUserMessageId) &&
      latestConversationUserMessageId !== previous.latestUserMessageId;
    previousConversationStateRef.current = {
      sessionKey: contextualLookupSessionKey,
      latestUserMessageId: latestConversationUserMessageId,
    };
    if (!shouldScroll) return;

    const animationFrameId = window.requestAnimationFrame(
      scrollContentToLatestUserTurn,
    );
    return () => window.cancelAnimationFrame(animationFrameId);
  }, [
    contextualLookupSessionKey,
    latestConversationUserMessageId,
    scrollContentToLatestUserTurn,
  ]);

  const sourceBuckets = useMemo(() => {
    const buckets = new Map<string, { label: string; count: number }>();

    for (const item of usages) {
      const label =
        item.source_label ||
        item.chapter_title ||
        item.source_title ||
        item.source_id ||
        item.source_type.replace(/_/g, " ");
      const key = `${item.source_type}::${item.source_id || label}`;
      const current = buckets.get(key);
      if (current) {
        current.count += 1;
      } else {
        buckets.set(key, { label, count: 1 });
      }
    }

    return Array.from(buckets.values()).sort((a, b) => b.count - a.count);
  }, [usages]);

  const groupedUsages = useMemo(() => {
    const groups = new Map<
      string,
      {
        sourceLabel: string;
        sourceType: string;
        createdAt: string;
        items: HistoryItem[];
      }
    >();

    for (const item of usages) {
      const sourceLabel =
        item.chapter_title ||
        item.source_title ||
        item.source_label ||
        item.source_id ||
        item.source_type.replace(/_/g, " ");
      const groupKey = `${item.source_type}::${item.source_id || sourceLabel}`;
      const existing = groups.get(groupKey);
      if (existing) {
        existing.items.push(item);
        if (new Date(item.created_at) > new Date(existing.createdAt)) {
          existing.createdAt = item.created_at;
        }
      } else {
        groups.set(groupKey, {
          sourceLabel,
          sourceType: item.source_type,
          createdAt: item.created_at,
          items: [item],
        });
      }
    }

    return Array.from(groups.values()).sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }, [usages]);

  const selectedTab =
    tabSelection?.owner === tabOwner ? tabSelection.tab : null;
  const explicitTab =
    selectedTab &&
    ((selectedTab === "HISTORY" && !localOnly) ||
      (selectedTab === "USAGES" && showUsagesTab) ||
      dictionaryTabs.some((tab) => tab.key === selectedTab))
      ? selectedTab
      : null;
  useEffect(() => {
    if (tabSelection && !explicitTab) setTabSelection(null);
  }, [explicitTab, tabSelection]);
  const selectTab = useCallback(
    (tab: ActiveTab) => {
      if (tab === explicitTab) return;
      setTabSelection({ owner: tabOwner, tab });
      setLinkedExplanationOwner(null);
      onLookupInteraction?.({
        type: "section_viewed",
        section:
          tab === "USAGES"
            ? "usages"
            : tab === "HISTORY"
              ? "history"
              : "dictionary",
      });
    },
    [explicitTab, onLookupInteraction, tabOwner],
  );
  const usableDefinitions = dictionaryTabs.filter(
    ({ entries, payload }) =>
      entries.length > 0 ||
      (payload.body?.kind === "html" &&
        payload.source?.origin === "device" &&
        payload.revision),
  );
  const preferredDefinition =
    usableDefinitions.find(
      (tab) => tab.payload.sourceId === typedInspectorData?.preferredSourceId,
    ) ?? usableDefinitions[0];
  const waitingForDictionary =
    isInspecting ||
    dictionaryTabs.some((tab) => tab.payload.status === "pending");
  const recoveryTab = dictionaryTabs.find((tab) =>
    sourceReadFailed(tab.payload),
  );
  const effectiveTab =
    explicitTab ??
    preferredDefinition?.key ??
    (waitingForDictionary
      ? null
      : showUsagesTab
        ? "USAGES"
        : (recoveryTab?.key ??
          dictionaryTabs[0]?.key ??
          (!localOnly && history.length ? "HISTORY" : null)));
  const activeDictionarySource = dictionaryTabs.find(
    (tab) => tab.key === effectiveTab,
  )?.payload;
  const lookupReadFailed =
    typedInspectorData?.dictionaryState === "unavailable" &&
    !preferredDefinition;
  const activeSourceReadFailed =
    sourceReadFailed(activeDictionarySource) &&
    !usableDefinitions.some((tab) => tab.key === effectiveTab);
  const showDictionaryFailure =
    !waitingForDictionary && (lookupReadFailed || activeSourceReadFailed);
  const htmlActive =
    activeDictionarySource?.body?.kind === "html" &&
    activeDictionarySource?.source?.origin === "device";
  const linkedExplanationKey =
    htmlActive && !localOnly && (contextExplanation.trim() || isExplaining)
      ? JSON.stringify([
          tabOwner,
          effectiveTab,
          activeDictionarySource.revision,
        ])
      : null;
  const showLinkedExplanation =
    linkedExplanationKey !== null &&
    linkedExplanationOwner === linkedExplanationKey;
  const showHelp = !htmlActive || showLinkedExplanation;
  const explanationLabel = t(
    `learning:dictionary.styles.${currentStyle === "simple" || currentStyle === "deep" ? currentStyle : "default"}`,
  );

  const orderedDictionaryTabs = useMemo(() => {
    const activeIndex = dictionaryTabs.findIndex(
      (tab) => tab.key === effectiveTab,
    );
    if (activeIndex <= 0) return dictionaryTabs;

    return [
      ...dictionaryTabs.slice(activeIndex),
      ...dictionaryTabs.slice(0, activeIndex),
    ];
  }, [dictionaryTabs, effectiveTab]);
  const hasDictionaryTabs = orderedDictionaryTabs.length > 0;

  useEffect(() => {
    backgroundFetchKeyRef.current = null;
    setHistoryResult(null);
    setUsages([]);
    setIsUsagesLoading(false);
  }, [tabOwner]);

  useEffect(() => {
    if (
      localOnly ||
      !shouldStartWordInspectorBackgroundFetch({
        selectedWord,
        hasInspectorData,
        isInspecting,
        hasStarted: backgroundFetchKeyRef.current === tabOwner,
      })
    ) {
      return;
    }

    backgroundFetchKeyRef.current = tabOwner;

    let cancelled = false;
    const cancelScheduledFetch = scheduleWordInspectorBackgroundFetch(() => {
      if (cancelled || !selectedWord) {
        return;
      }

      setIsUsagesLoading(true);

      getWordContexts(selectedWord, { limit: 30 })
        .then((res) => {
          if (!cancelled)
            setHistoryResult({
              owner: tabOwner,
              items: Array.isArray(res) ? (res as HistoryItem[]) : [],
            });
        })
        .catch((error) => {
          if (cancelled) return;
          reportWebActionFailure(error, {
            operation: "dictionary.lookup_history.load",
            severity: "warning",
          });
          setHistoryResult({ owner: tabOwner, items: [] });
        });

      const usageScopeOptions =
        lookupSourceMeta?.sourceType === "epub" && lookupSourceMeta.sourceId
          ? {
              sourceType: "epub",
              sourceId: lookupSourceMeta.sourceId,
              scope: "current_book" as const,
            }
          : {};

      getWordUsages(selectedWord, {
        limit: 10,
        excludeSentence: currentSentenceContext || undefined,
        ...usageScopeOptions,
      })
        .then((res) => {
          if (!cancelled && Array.isArray(res)) {
            setUsages(res as HistoryItem[]);
          }
        })
        .catch((error) => {
          reportWebActionFailure(error, {
            operation: "dictionary.word_usages.load",
            severity: "warning",
          });
        })
        .finally(() => {
          if (!cancelled) {
            setIsUsagesLoading(false);
          }
        });
    });

    return () => {
      cancelled = true;
      cancelScheduledFetch();
      if (backgroundFetchKeyRef.current === tabOwner)
        backgroundFetchKeyRef.current = null;
    };
  }, [
    tabOwner,
    selectedWord,
    currentSentenceContext,
    lookupSourceMeta?.sourceType,
    lookupSourceMeta?.sourceId,
    isInspecting,
    hasInspectorData,
    localOnly,
  ]);

  if (!selectedWord) return null;

  const showOnlineVisualization =
    !localDesktopImages &&
    (isGeneratingImage || generatedImage || canGenerateImage);
  const visualization = protectedImage.url ? (
    <div className="relative group overflow-hidden rounded border border-border">
      <img
        src={protectedImage.url}
        onError={protectedImage.onError}
        alt={t("dictionary:media.visualizationAlt", { term: selectedWord })}
        className="w-full h-auto object-cover max-h-[200px]"
      />
    </div>
  ) : null;

  return (
    <WordInspectorFrame
      label={t("dictionary:actions.lookupDialog", { term: selectedWord })}
      closeLabel={t("dictionary:actions.closeDictionary")}
      onClose={onClose}
      onUserActivity={onUserActivity}
      reserveReviewSidebarSpace={reserveReviewSidebarSpace}
      htmlActive={htmlActive}
      closePromptId={practice?.promptId}
      closeOnFocusOnly={closeOnFocusOnly}
      notice={
        showDictionaryFailure && (
          <DictionaryReadFailureNotice
            key={JSON.stringify([
              tabOwner,
              lookupReadFailed ? null : effectiveTab,
            ])}
            onRetry={onRetryDictionary}
          />
        )
      }
      header={
        <>
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-4">
            <span className="line-clamp-2 min-w-0 break-words text-2xl font-serif font-bold tracking-tight text-text-primary drop-shadow-sm">
              {typedInspectorData?.word || selectedWord}
            </span>
            {!localOnly && (
              <button
                onClick={() => {
                  if (!needsNanoPreparation)
                    onLookupInteraction?.({ type: "pronunciation_requested" });
                  pronunciation.play();
                }}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-raised text-action-primary-bg transition-all hover:border-transparent hover:bg-action-primary-bg hover:text-text-inverse active:scale-95"
                aria-busy={pronunciation.isPlaying || preparingNano}
                disabled={preparingNano}
                aria-label={
                  needsNanoPreparation
                    ? preparationLabel
                    : t("dictionary:actions.playPronunciationFor", {
                        term: selectedWord,
                      })
                }
                title={
                  needsNanoPreparation
                    ? preparationLabel
                    : t("dictionary:actions.playPronunciation")
                }
              >
                {preparingNano ? (
                  <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                ) : pronunciation.preparationStatus === "error" ? (
                  <RefreshCw className="h-4 w-4" />
                ) : needsNanoPreparation ? (
                  <Download className="h-4 w-4" />
                ) : (
                  <Volume2 className="w-4 h-4 fill-current" />
                )}
              </button>
            )}
          </div>
          {linkedExplanationKey !== null ? (
            <button
              type="button"
              aria-label={explanationLabel}
              title={explanationLabel}
              aria-pressed={showLinkedExplanation}
              onClick={() =>
                setLinkedExplanationOwner(
                  showLinkedExplanation ? null : linkedExplanationKey,
                )
              }
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-raised text-action-primary-bg hover:bg-surface-raisedHover aria-pressed:border-action-primary-bg"
            >
              <FileText className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
          {!practice && showVocabularyActions && onAddToReview && (
            <WordInspectorReviewToggle
              key={JSON.stringify([disclosureIdentity, lookupSourceKey])}
              term={selectedWord}
              onAddToReview={onAddToReview}
              onMarkAsKnown={onMarkAsKnown}
            />
          )}
        </>
      }
    >
      {/* Content - Using DictionaryResults */}
      <div
        ref={contentScrollRef}
        className={`relative z-10 min-h-0 flex-1 overscroll-y-contain custom-scrollbar p-1 ${htmlActive ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`}
        style={{ contain: "layout paint", scrollbarGutter: "stable" }}
        onScroll={onUserActivity}
      >
        <div
          className={
            !showHelp
              ? "hidden"
              : htmlActive
                ? "min-h-0 flex-1 overflow-y-auto custom-scrollbar"
                : "contents"
          }
        >
          {/* Streaming Context Explanation Section */}
          {!localOnly && showHelp && (contextExplanation || isExplaining) && (
            <ReviewHelpDisclosure
              identity={explanationIdentity}
              available={Boolean(contextExplanation.trim() || generatedImage)}
              onExpose={onMeaningExposure ? beforeMeaning : undefined}
            >
              <LookupExplanationCard
                text={contextExplanation}
                isStreaming={isExplaining}
                revealKey={
                  explanationIdentity ||
                  `${selectedWord}:${currentSentenceContext}:${currentStyle}`
                }
                currentStyle={currentStyle}
                onExplainStyle={(style) => {
                  onExplainStyle(style);
                  scrollContentToTop();
                }}
              >
                {/* Generated Image Section */}
                {showOnlineVisualization && (
                  <div className="mt-4 border-t border-action-primary-bg/20 pt-3">
                    <div className="flex items-center gap-2 mb-2">
                      <ImageIcon className="w-3 h-3 text-status-warning-fg" />
                      <span className="text-xs text-status-warning-fg uppercase tracking-wider font-mono">
                        {t("dictionary:media.visualizationTitle")}
                      </span>
                    </div>

                    {isGeneratingImage || protectedImage.isLoading ? (
                      <div className="flex flex-col items-center justify-center py-4 bg-surface-canvas/20 rounded">
                        <Loader2 className="w-5 h-5 animate-spin text-status-warning-fg mb-2" />
                        <span className="text-[10px] text-text-muted uppercase font-mono tracking-widest">
                          {t("dictionary:status.generatingImage")}
                        </span>
                      </div>
                    ) : (
                      (visualization ?? (
                        <button
                          onClick={
                            generatedImage
                              ? protectedImage.retry
                              : onGenerateImage
                          }
                          className="w-full py-2 bg-status-warning-fg/10 border border-status-warning-fg/30 text-status-warning-fg hover:bg-status-warning-fg/20 transition-colors rounded text-xs font-mono uppercase tracking-wider flex items-center justify-center gap-2"
                        >
                          <ImageIcon className="w-3 h-3" />
                          {t("dictionary:actions.generateVisualization")}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </LookupExplanationCard>
            </ReviewHelpDisclosure>
          )}

          {localDesktopImages && showHelp && visualization ? (
            <ReviewHelpDisclosure
              identity={disclosureIdentity}
              available
              onExpose={onMeaningExposure ? beforeMeaning : undefined}
            >
              {visualization}
            </ReviewHelpDisclosure>
          ) : null}

          {showHelp && conversation ? (
            <div
              ref={conversationAnchorRef}
              data-testid="contextual-conversation-scroll-anchor"
            >
              <ContextualLookupConversation
                ref={conversationHandleRef}
                conversation={conversation}
                onBeforeResponse={
                  onMeaningExposure ? beforeFollowUp : undefined
                }
                disclosureIdentity={disclosureIdentity}
              />
            </div>
          ) : null}
        </div>
        {/* Keep the linked page laid out at its original size. Collapsing a
            linked iframe resets its internal scroll even without remounting. */}
        <div
          inert={showLinkedExplanation}
          aria-hidden={showLinkedExplanation ? true : undefined}
          className={
            showLinkedExplanation
              ? "invisible pointer-events-none absolute inset-1 flex min-h-0 flex-col"
              : "contents"
          }
        >
          {isInspecting &&
          !typedInspectorData?.found &&
          !typedInspectorData?.sources?.length ? (
            <div className="flex flex-col items-center justify-center space-y-4 p-12 text-text-muted">
              <div className="relative">
                <div className="absolute inset-0 bg-action-primary-bg/20 blur-xl rounded-full animate-pulse" />
                <Loader2 className="relative w-8 h-8 animate-spin text-action-primary-bg" />
              </div>
              <span className="text-[10px] uppercase tracking-[0.2em] font-mono">
                {t("dictionary:status.retrieving")}
              </span>
            </div>
          ) : dictionaryTabs.length > 0 ||
            typedInspectorData?.found ||
            history.length > 0 ||
            usages.length > 0 ? (
            <div className="flex min-h-0 flex-1 flex-col h-full">
              {/* Dictionary Tabs */}
              <div className="shrink-0 z-10 sticky top-0 bg-surface-canvas/95 px-4 pt-2 backdrop-blur-xl md:bg-surface-canvas md:backdrop-blur-none">
                <div className="flex items-stretch gap-2">
                  {hasDictionaryTabs ? (
                    <div className="reading-dictionary-tab-scrollbar flex min-w-0 flex-1 gap-2 overflow-x-auto overscroll-x-contain border-e border-border-subtle pb-1">
                      {orderedDictionaryTabs.map((tab) => (
                        <button
                          key={tab.key}
                          onClick={() => selectTab(tab.key)}
                          className={`min-w-[7.5rem] max-w-[10rem] flex-none py-2 text-[10px] font-bold uppercase tracking-widest transition-all rounded-t-lg border-b-2 ${
                            effectiveTab === tab.key
                              ? "text-action-primary-bg border-action-primary-bg bg-action-primary-bg/5"
                              : "text-text-muted border-transparent hover:bg-surface-raisedHover hover:text-text-primary"
                          }`}
                          title={tab.label}
                        >
                          <span className="block truncate px-2">
                            {tab.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <div
                    className={`flex gap-2 ${hasDictionaryTabs ? "flex-none" : "flex-1"}`}
                  >
                    {showUsagesTab ? (
                      <button
                        onClick={() => selectTab("USAGES")}
                        className={`${hasDictionaryTabs ? "min-w-[5.75rem]" : "min-w-0 flex-1"} py-2 px-2 text-[9px] font-bold uppercase tracking-wider whitespace-nowrap transition-all rounded-t-lg border-b-2 ${
                          effectiveTab === "USAGES"
                            ? "text-action-primary-bg border-action-primary-bg bg-action-primary-bg/5"
                            : "text-text-muted border-transparent hover:bg-surface-raisedHover hover:text-text-primary"
                        }`}
                      >
                        {t("dictionary:tabs.usages", {
                          formattedCount: formatter.formatNumber(usages.length),
                        })}
                      </button>
                    ) : null}
                    <button
                      disabled={localOnly}
                      onClick={() => selectTab("HISTORY")}
                      className={`${hasDictionaryTabs ? "min-w-[6rem]" : "min-w-0 flex-1"} py-2 px-2 text-[9px] font-bold uppercase tracking-wider whitespace-nowrap transition-all rounded-t-lg border-b-2 ${
                        effectiveTab === "HISTORY"
                          ? "text-action-primary-bg border-action-primary-bg bg-action-primary-bg/5"
                          : "text-text-muted border-transparent hover:bg-surface-raisedHover hover:text-text-primary"
                      }`}
                    >
                      {t("dictionary:tabs.history", {
                        formattedCount: formatter.formatNumber(history.length),
                      })}
                    </button>
                  </div>
                </div>
              </div>

              {/* Results */}
              <div
                className={`min-h-0 flex-1 ${htmlActive ? "flex flex-col" : "p-4 mt-2"}`}
              >
                {localOnly &&
                  (effectiveTab === "USAGES" || effectiveTab === "HISTORY") && (
                    <p className="p-4 text-sm text-text-secondary">
                      {t("dictionary:linked.localOnlyHint")}
                    </p>
                  )}
                {effectiveTab === null && waitingForDictionary ? (
                  <p role="status" className="p-4 text-sm text-text-secondary">
                    {t("dictionary:status.retrieving")}
                  </p>
                ) : null}
                {dictionaryUnavailable &&
                !(effectiveTab === null && waitingForDictionary) &&
                effectiveTab !== "USAGES" &&
                effectiveTab !== "HISTORY" ? (
                  <div className="flex flex-col items-center justify-center p-8 text-center text-text-muted">
                    <BookOpen className="mb-4 h-8 w-8 opacity-50" />
                    <p className="mb-2 text-lg font-serif text-text-secondary">
                      {t("dictionary:unavailable.title")}
                    </p>
                    <p className="max-w-[260px] text-xs leading-5">
                      {t("dictionary:unavailable.description")}
                    </p>
                  </div>
                ) : null}
                {!localOnly &&
                  (effectiveTab === "USAGES" || effectiveTab === "HISTORY") && (
                    <div className="space-y-4 animate-in slide-in-from-right-4 px-2 duration-300 rtl:slide-in-from-left-4">
                      {effectiveTab === "USAGES" ? (
                        <div className="mb-4 flex items-center justify-between">
                          <div className="flex items-center font-mono text-[10px] uppercase tracking-widest text-text-muted">
                            <span>{t("dictionary:context.otherUsages")}</span>
                          </div>
                          <span className="font-mono text-[9px] text-text-muted">
                            {t("dictionary:context.usageCapacity", {
                              count: usages.length,
                              formattedCount: formatter.formatNumber(
                                usages.length,
                              ),
                              formattedMaximum: formatter.formatNumber(10),
                            })}
                          </span>
                        </div>
                      ) : null}

                      {effectiveTab === "USAGES" &&
                        sourceBuckets.length > 0 && (
                          <div className="mb-4 rounded-xl border border-border-default bg-surface-raised/30 p-3">
                            <div className="mb-2 text-[9px] font-mono uppercase tracking-widest text-text-muted">
                              {t("dictionary:context.sources", {
                                count: sourceBuckets.length,
                                formattedCount: formatter.formatNumber(
                                  sourceBuckets.length,
                                ),
                              })}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {sourceBuckets.map((bucket, idx) => (
                                <span
                                  key={`${bucket.label}-${idx}`}
                                  className="inline-flex items-center gap-1 rounded-full border border-border-default bg-surface-card px-2 py-1 text-[10px] text-text-secondary"
                                  title={bucket.label}
                                >
                                  <span className="max-w-[220px] truncate">
                                    {bucket.label}
                                  </span>
                                  <span className="opacity-70">
                                    {t("dictionary:context.sourceOccurrences", {
                                      formattedCount: formatter.formatNumber(
                                        bucket.count,
                                      ),
                                    })}
                                  </span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                      {effectiveTab === "USAGES" && isUsagesLoading && (
                        <div className="rounded-xl border border-border-default bg-surface-raised/20 p-4 text-xs text-text-muted">
                          {t("dictionary:context.loadingUsages")}
                        </div>
                      )}

                      {effectiveTab === "USAGES" &&
                        !isUsagesLoading &&
                        usages.length === 0 && (
                          <div className="rounded-xl border border-border-default bg-surface-raised/20 p-4 text-xs text-text-muted">
                            {t("dictionary:context.emptyUsages")}
                          </div>
                        )}

                      {effectiveTab === "HISTORY" && isHistoryLoading && (
                        <div
                          role="status"
                          className="rounded-xl border border-border-default bg-surface-raised/20 p-4 text-xs text-text-muted"
                        >
                          {t("dictionary:context.loadingHistory")}
                        </div>
                      )}

                      {effectiveTab === "HISTORY" &&
                        !isHistoryLoading &&
                        history.length === 0 && (
                          <div className="rounded-xl border border-border-default bg-surface-raised/20 p-4 text-xs text-text-muted">
                            {t("dictionary:context.emptyHistory")}
                          </div>
                        )}

                      <div className="space-y-3">
                        {(effectiveTab === "USAGES"
                          ? groupedUsages.map((group, groupIdx) => ({
                              source_type: group.sourceType,
                              source_title: group.sourceLabel,
                              chapter_title: null,
                              source_label: group.sourceLabel,
                              source_id: null,
                              created_at: group.createdAt,
                              context_sentence: "",
                              __group: group,
                              __idx: groupIdx,
                            }))
                          : history
                        ).map((item, idx) => {
                          const usageGroup =
                            effectiveTab === "USAGES"
                              ? (
                                  item as HistoryItem & {
                                    __group: {
                                      sourceLabel: string;
                                      sourceType: string;
                                      createdAt: string;
                                      items: HistoryItem[];
                                    };
                                    __idx: number;
                                  }
                                ).__group
                              : null;
                          const date = new Date(item.created_at);
                          const isRecent = now - date.getTime() < 86400000; // 24h
                          const SourceIcon = getHistorySourceIcon(
                            item.source_type,
                          );
                          const { primaryTitle, secondaryTitle } =
                            getHistorySourceTitles(
                              item,
                              t("dictionary:sources.unknown"),
                              formatter.compare,
                            );

                          return (
                            <div
                              key={idx}
                              className="group relative overflow-hidden rounded-xl border border-border-subtle bg-surface-raised/50 backdrop-blur-sm transition-all duration-300 hover:border-border-hover hover:bg-surface-raisedHover md:bg-surface-raised md:backdrop-blur-none"
                            >
                              <div className="p-4">
                                {/* Header */}
                                <div className="flex items-center justify-between mb-3">
                                  <div className="flex items-center gap-2">
                                    <div className="rounded bg-surface-raised p-1 text-text-muted transition-colors group-hover:bg-surface-cardHover group-hover:text-text-secondary">
                                      <SourceIcon className="h-3 w-3" />
                                    </div>
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted font-mono">
                                      {item.source_type.replace(/_/g, " ")}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-1.5 text-[10px] text-text-muted font-mono">
                                    <Calendar className="w-2.5 h-2.5 opacity-50" />
                                    <span>
                                      {formatter.formatInstant(date, {
                                        month: "short",
                                        day: "numeric",
                                      }) || t("dictionary:context.dateUnknown")}
                                    </span>
                                    {isRecent && (
                                      <span className="ms-1 rounded bg-surface-card px-1.5 py-0.5 text-[9px] text-text-muted">
                                        {t("dictionary:context.new")}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="mb-3 min-w-0">
                                  <div
                                    className="truncate text-xs font-medium text-text-secondary"
                                    title={primaryTitle}
                                  >
                                    {primaryTitle}
                                    {usageGroup ? (
                                      <span className="ms-2 text-[10px] text-text-muted">
                                        {t("dictionary:context.contextCount", {
                                          count: usageGroup.items.length,
                                          formattedCount:
                                            formatter.formatNumber(
                                              usageGroup.items.length,
                                            ),
                                        })}
                                      </span>
                                    ) : null}
                                  </div>
                                  {secondaryTitle ? (
                                    <div
                                      className="mt-0.5 truncate text-[10px] text-text-muted"
                                      title={secondaryTitle}
                                    >
                                      {secondaryTitle}
                                    </div>
                                  ) : null}
                                </div>

                                {/* Content */}
                                <div className="relative space-y-2">
                                  {(usageGroup ? usageGroup.items : [item]).map(
                                    (usageItem, usageIdx) => (
                                      <div
                                        key={`${idx}-${usageIdx}`}
                                        className="border-s border-border-default ps-2 font-serif text-sm leading-relaxed text-text-secondary transition-colors group-hover:border-border-hover"
                                      >
                                        <DangerousHtml
                                          html={usageItem.context_sentence.replace(
                                            new RegExp(
                                              `\\b${selectedWord}\\b`,
                                              "gi",
                                            ),
                                            (match) =>
                                              `<strong class="text-text-primary font-bold">${match}</strong>`,
                                          )}
                                        />
                                      </div>
                                    ),
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                {dictionaryTabs.map((tab) =>
                  effectiveTab === tab.key ? (
                    tab.payload.body?.kind === "html" &&
                    tab.payload.source?.origin === "device" &&
                    tab.payload.revision ? (
                      <DeviceDictionaryBody
                        key={`${tab.key}:${tab.payload.revision}:${typedInspectorData?.word}:${meaningExposureKey}`}
                        onBeforeExpose={
                          onMeaningExposure ? beforeMeaning : undefined
                        }
                        disclosureIdentity={disclosureIdentity}
                        installationId={tab.payload.source.installationId}
                        revision={tab.payload.revision}
                        body={tab.payload.body}
                        query={typedInspectorData?.word || selectedWord}
                        onLookupTerm={onLookupTerm}
                        onClose={onClose}
                        scrollOffsets={dictionaryScrollOffsets}
                        hidden={showLinkedExplanation}
                      />
                    ) : tab.entries.length > 0 ? (
                      <ReviewHelpDisclosure
                        key={tab.key}
                        identity={JSON.stringify([
                          disclosureIdentity,
                          "dictionary",
                          tab.key,
                          tab.payload.revision,
                          tab.entries,
                        ])}
                        onExpose={onMeaningExposure ? beforeMeaning : undefined}
                      >
                        <MemoizedDictionaryResults
                          word={selectedWord}
                          source={tab.label}
                          entries={tab.entries}
                          onLookupTerm={onLookupTerm}
                        />
                      </ReviewHelpDisclosure>
                    ) : sourceReadFailed(tab.payload) &&
                      tab.payload.source?.origin !== "device" ? null : (
                      <div
                        key={tab.key}
                        className="p-4 text-sm text-text-secondary"
                      >
                        {!sourceReadFailed(tab.payload) && (
                          <p role="status">
                            {t(
                              tab.payload.status === "pending"
                                ? "dictionary:status.preparing"
                                : tab.payload.status === "not-found"
                                  ? "dictionary:notFound.title"
                                  : "dictionary:linked.sourceUnavailable",
                            )}
                          </p>
                        )}
                        {tab.payload.source?.origin === "device" &&
                          tab.payload.status !== "pending" && (
                            <a
                              href="/settings/device-dictionaries"
                              onClick={onClose}
                              className="block p-2 text-action-primary-bg"
                            >
                              {t("common:actions.openSettings")}
                            </a>
                          )}
                      </div>
                    )
                  ) : null,
                )}
              </div>
            </div>
          ) : typedInspectorData?.dictionaryState ===
            "unavailable" ? null : dictionaryUnavailable ? (
            <div className="flex flex-col items-center justify-center p-12 text-center text-text-muted">
              <div className="mb-4 rounded-full bg-surface-raised p-4">
                <BookOpen className="h-8 w-8 opacity-50" />
              </div>
              <p className="mb-2 text-lg font-serif text-text-secondary">
                {t("dictionary:unavailable.title")}
              </p>
              <p className="max-w-[260px] text-xs leading-5">
                {t("dictionary:unavailable.description")}
              </p>
            </div>
          ) : typedInspectorData?.found === false ? (
            <div className="flex flex-col items-center justify-center p-12 text-text-muted">
              <div className="mb-4 rounded-full bg-surface-raised p-4">
                <X className="w-8 h-8 opacity-50" />
              </div>
              <p className="mb-2 text-lg font-serif text-text-secondary">
                {t("dictionary:notFound.title")}
              </p>
              <p className="text-xs font-mono text-center max-w-[200px]">
                {t("dictionary:notFound.description", {
                  term: selectedWord,
                })}
              </p>
            </div>
          ) : typedInspectorData == null ? (
            <div className="flex flex-col items-center justify-center space-y-4 p-12 text-text-muted">
              <div className="relative">
                <div className="absolute inset-0 bg-action-primary-bg/20 blur-xl rounded-full animate-pulse" />
                <Loader2 className="relative w-8 h-8 animate-spin text-action-primary-bg" />
              </div>
              <span className="text-[10px] uppercase tracking-[0.2em] font-mono">
                {t("dictionary:status.preparing")}
              </span>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center p-12 text-status-error-fg/70">
              <AlertTriangle className="w-8 h-8 mb-4 opacity-50" />
              <span className="text-xs font-mono uppercase tracking-widest">
                {t("dictionary:status.connectionError")}
              </span>
            </div>
          )}
        </div>
      </div>

      {showHelp && conversation && contextualLookupSessionKey ? (
        <ContextualLookupComposer
          conversation={conversation}
          sessionKey={contextualLookupSessionKey}
        />
      ) : null}
    </WordInspectorFrame>
  );
};

interface SentenceWordInspectorProps {
  sentence: string;
  sentenceHelp: ReturnType<typeof useSentenceHelp>;
  onClose: () => void;
}

function SentenceWordInspector({
  sentence,
  sentenceHelp: help,
  onClose,
}: SentenceWordInspectorProps) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const title = t("learning:reviewWorkspace.help");
  return (
    <WordInspectorFrame
      label={title}
      closeLabel={t("common:actions.close")}
      header={<h2 className="font-semibold text-text-primary">{title}</h2>}
      onClose={onClose}
      reserveReviewSidebarSpace={help.sceneKind === "review"}
    >
      <div
        ref={scrollRef}
        className="relative z-10 min-h-0 flex-1 overscroll-y-contain custom-scrollbar overflow-y-auto p-1"
      >
        <blockquote
          dir="auto"
          className="m-4 border-s-2 border-action-primary-bg ps-3 font-serif text-base leading-7 text-text-primary"
        >
          {sentence}
        </blockquote>
        {help.explanation || help.loading || help.gating ? (
          <LookupExplanationCard
            text={help.explanation}
            isStreaming={help.loading}
            revealKey={`${help.sessionKey}:${help.displayMode}`}
            currentStyle={help.displayMode}
            onExplainStyle={(style) => {
              void help.requestMode(style);
              scrollRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
            }}
          />
        ) : null}
        {help.error ? (
          <div role="alert" className="mx-5 my-3 text-sm text-status-error-fg">
            <p>{t("learning:sentenceAssistance.errors.message")}</p>
            <button
              type="button"
              className="min-h-10 text-action-primary-bg underline"
              onClick={() =>
                void (help.unclearError
                  ? help.reportStillUnclear()
                  : help.requestMode(help.mode))
              }
            >
              {t("common:actions.retry")}
            </button>
          </div>
        ) : null}
        {help.showStillUnclear ? (
          <button
            type="button"
            data-testid="review-target-still-unclear"
            aria-pressed={help.reportedUnclear}
            disabled={!help.canReportStillUnclear}
            onClick={() => void help.reportStillUnclear()}
            className={`mx-4 my-2 min-h-11 w-[calc(100%-2rem)] rounded-lg border border-border-default px-3 text-sm ${help.reportedUnclear ? "bg-action-primary-bg text-text-inverse" : "bg-surface-raised text-text-secondary disabled:opacity-50"}`}
          >
            {t("learning:sentenceReview.stillUnclear")}
          </button>
        ) : null}
        {help.followUpEnabled ? (
          <ContextualLookupConversation conversation={help.conversation} />
        ) : null}
      </div>
      {help.followUpEnabled ? (
        <ContextualLookupComposer
          conversation={help.conversation}
          sessionKey={help.sessionKey}
          placeholder={t("dictionary:conversation.askLabel")}
        />
      ) : null}
    </WordInspectorFrame>
  );
}

export default function WordInspector(
  props: WordInspectorProps | SentenceWordInspectorProps,
) {
  // Sentence mode never mounts lexical history, usage, or pronunciation owners.
  if ("sentenceHelp" in props) return <SentenceWordInspector {...props} />;
  return <LexicalWordInspector {...props} />;
}
