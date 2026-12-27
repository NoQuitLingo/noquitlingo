import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import {
  authService,
  contentProgressApi,
  sentenceStudyApi,
  runWithRequestDeadline,
  getLocalLearningAccess,
  type ContentProgressRequest,
} from "@noquitlingo/api";
import { ContentActivityBuffer } from "../utils/contentActivityBuffer";
import {
  identifyLexicalItem,
  canonicalizeText,
} from "@noquitlingo/language-core";
import { materialLanguage } from "../language/learningLanguage";
import {
  isPreparedSentenceStudyComplete,
  type SentenceStudyReadyContent,
} from "../utils/loadSentenceStudyContent";
import {
  createReadingProgressBinding,
  type ReadingProgressBinding,
} from "../utils/readingProgressBinding";
import { createReadingProgressWriter } from "../utils/readingProgressWriter";
import {
  createReadingBookmarkController,
  readingBookmarkIdentity,
  type ReadingBookmarkController,
} from "../utils/readingBookmarkController";
import {
  readingBookmarkDisk,
  ReadingBookmarkLocalFailure,
} from "../utils/readingBookmarkSync";
import { restoreReadingBookmarkIfAbsent } from "../utils/readingBookmarkStore";
import { CacheReadError } from "../clientCache/errors";
import { learningContentRevision } from "../localData/features/learning";
import {
  getSentenceStudySentenceCount,
  isSentenceStudyCapableBundle,
} from "../utils/sentenceStudyCapabilities";
import type { SentenceStudyAnswer } from "./useSentenceStudyHelp";
import { useSentenceStudyCompletion } from "./useSentenceStudyCompletion";
import { getPlatformAdapter } from "../platform/adapter";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";

export interface StudyProgress {
  studied_count: number;
  current_index: number;
  clear_count: number;
  unclear_count: number;
}

export type ViewState = "LOADING" | "STUDYING" | "COMPLETED" | "ERROR";

function getValidSentenceAnchorIndex(
  anchor: unknown,
  total: number,
): number | null {
  if (!anchor || typeof anchor !== "object") {
    return null;
  }
  const record = anchor as { kind?: unknown; index?: unknown };
  if (record.kind !== "sentence" || typeof record.index !== "number") {
    return null;
  }
  const index = Math.floor(record.index);
  if (!Number.isFinite(index) || index < 0 || index >= total) {
    return null;
  }
  return index;
}

export function useSentenceStudy(
  content: SentenceStudyReadyContent,
  {
    binding,
    onPermissionDenied,
  }: {
    binding: ReadingProgressBinding;
    onPermissionDenied?: (status: 401 | 403 | 404) => void;
  },
) {
  // The cache boundary keys this owner by scope, canonical ID and revision.
  // Revalidation is not a new initial cursor/counter seed for a running session.

  const seed = useRef(content).current;
  const sourceId = seed.core.id;
  const sourceType = seed.core.source_type;
  const [{ learningLanguage, contentLanguage }] = useState(() =>
    materialLanguage(seed.core.metadata),
  );
  const visibleLanguage = materialLanguage(content.core.metadata);
  const contentRevision = learningContentRevision(seed.core);
  const visibleContentRevision = learningContentRevision(content.core);
  const activityBuffer = useRef(new ContentActivityBuffer()).current;
  const activityCurrent = useRef(
    authService.captureLocalAdmissionGuard(),
  ).current;
  const alive = useRef(false);
  const sessionEpoch = useRef(0);
  const writer = useRef<{
    save: (request: ContentProgressRequest) => Promise<void>;
    bookmark?: ReadingBookmarkController;
    dispose: () => void;
  } | null>(null);
  // Learning acceptance is irreversible. A failed bookmark save retries only
  // navigation, not the already committed observation or its counters.
  const pendingAdvance = useRef<{
    index: number;
    result: "clear" | "unclear";
    progress?: StudyProgress;
  } | null>(null);
  const answering = useRef<object | null>(null);
  const isCurrent = useCallback(
    () =>
      alive.current &&
      activityCurrent() &&
      binding.isCurrent() &&
      content.core.id === seed.core.id &&
      content.core.source_type === seed.core.source_type &&
      content.core.core_revision === seed.core.core_revision &&
      visibleContentRevision === contentRevision &&
      visibleLanguage.learningLanguage === learningLanguage &&
      visibleLanguage.contentLanguage === contentLanguage,
    [
      activityCurrent,
      binding,
      content.core.id,
      content.core.source_type,
      content.core.core_revision,
      contentRevision,
      visibleContentRevision,
      visibleLanguage.learningLanguage,
      visibleLanguage.contentLanguage,
      learningLanguage,
      contentLanguage,
      seed,
    ],
  );
  const captureSessionGuard = useCallback(() => {
    const epoch = sessionEpoch.current;
    return () => epoch === sessionEpoch.current && isCurrent();
  }, [isCurrent]);
  // State
  const [view, setView] = useState<ViewState>("LOADING");
  const [article, setArticle] = useState<any>(null);
  const [progress, setProgress] = useState<StudyProgress>({
    studied_count: 0,
    current_index: 0,
    clear_count: 0,
    unclear_count: 0,
  });
  const [currentIndex, setCurrentIndex] = useState(0);
  const [errorDescriptor, setErrorDescriptor] =
    useState<MessageDescriptor | null>(null);

  // Stats Tracking
  const [startTime, setStartTime] = useState(Date.now());
  const [wordClicks, setWordClicks] = useState<string[]>([]);
  const [phraseClicks, setPhraseClicks] = useState<string[]>([]);
  const loadHighlights = useCallback(
    (id: string, total: number, options: { signal: AbortSignal }) => {
      if (!learningLanguage) throw new CacheReadError("unavailable");
      return sentenceStudyApi.getStudyHighlights(id, total, {
        ...options,
        learningLanguage,
      });
    },
    [learningLanguage],
  );
  const {
    state: completion,
    start: loadCompletion,
    retry: retryCompletion,
  } = useSentenceStudyCompletion(loadHighlights);
  const [collocationResult, setCollocationResult] = useState<{
    sentenceText: string;
    collocations: any[];
  }>({ sentenceText: "", collocations: [] });
  // Init and advance own this cursor synchronously. A previous render's
  // passive effect must never rewind an already-persisted answer before cleanup.
  const currentIndexRef = useRef(currentIndex);
  const flatSentenceCountRef = useRef(0);
  const startTimeRef = useRef(startTime);
  const viewRef = useRef<ViewState>(view);

  // Helper: Flatten Sentences
  const flatSentences = useMemo(() => {
    if (!article?.blocks?.length) return article?.sentences || [];
    const sentences: any[] = [];
    article.blocks.forEach((block: any) => {
      if (block.type === "paragraph" && block.sentences) {
        block.sentences.forEach((text: string) => sentences.push({ text }));
      }
    });
    return sentences;
  }, [article]);

  const currentSentence = flatSentences[currentIndex];
  const captureItemGuard = useCallback(() => {
    const current = captureSessionGuard();
    return () =>
      current() &&
      viewRef.current === "STUDYING" &&
      currentIndexRef.current === currentIndex &&
      !answering.current &&
      !pendingAdvance.current;
  }, [captureSessionGuard, currentIndex]);

  const collocations = useMemo(
    () =>
      collocationResult.sentenceText === currentSentence?.text
        ? collocationResult.collocations
        : [],
    [collocationResult, currentSentence?.text],
  );

  useEffect(() => {
    flatSentenceCountRef.current = flatSentences.length;
  }, [flatSentences.length]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const resetStudyStartTime = useCallback(() => {
    const now = Date.now();
    startTimeRef.current = now;
    setStartTime(now);
  }, []);

  const updateView = useCallback((nextView: ViewState) => {
    viewRef.current = nextView;
    setView(nextView);
  }, []);

  // Initialize
  const init = useCallback(
    async (signal: AbortSignal) => {
      updateView("LOADING");
      setErrorDescriptor(null);
      const current = captureSessionGuard();
      try {
        if (!current()) return;
        const { article: art, progress: prog } = seed;

        const total = getSentenceStudySentenceCount(seed.core);
        const contentResumeIndex = getValidSentenceAnchorIndex(
          art.metadata.resume_anchor,
          total,
        );
        let resumeIndex = contentResumeIndex ?? 0;
        if (!learningLanguage || !isSentenceStudyCapableBundle(seed.core)) {
          setArticle(art);
          setProgress({ ...prog, current_index: resumeIndex });
          setErrorDescriptor(
            describeMessage(
              "learning:sentenceStudy.errors.notSupportedMessage",
            ),
          );
          updateView("ERROR");
          return;
        }

        const storage = getPlatformAdapter()?.storage;
        if (!storage) throw new Error("Study progress storage unavailable");
        const frozenBinding = createReadingProgressBinding(
          binding.scope,
          current,
        );
        if (getLocalLearningAccess()) {
          const identity = readingBookmarkIdentity(seed.core);
          if (
            !Object.prototype.hasOwnProperty.call(
              art.metadata,
              "resume_anchor",
            ) &&
            prog.source_id === seed.core.id &&
            Number.isSafeInteger(prog.current_index) &&
            prog.current_index > 0 &&
            prog.current_index < total
          ) {
            // The ready seed already binds prepared Study evidence to this exact
            // core/document. Older Study saved only the legacy outbox; migrate a
            // missing canonical row without editing that receipt or the evidence.
            // The atomic result, including a concurrent intentional zero, wins.
            const restored = await runWithRequestDeadline(
              (activeSignal) => {
                const owner = {
                  storage,
                  binding: frozenBinding,
                  identity,
                  signal: activeSignal,
                };
                return readingBookmarkDisk(owner, () =>
                  restoreReadingBookmarkIfAbsent(owner, {
                    kind: "sentence",
                    index: prog.current_index,
                  }),
                );
              },
              2_000,
              signal,
            );
            if (!current() || signal.aborted) return;
            resumeIndex = restored.value.anchor.index;
          }
          if (!current() || signal.aborted) return;
          // The loader's bookmark is a disposed entry bridge. Own a fresh writer
          // here, but never replace this session's frozen seed restoration anchor.
          const bookmark = createReadingBookmarkController({
            storage,
            binding: frozenBinding,
            identity,
            signal,
          });
          let denied: string | undefined;
          const unsubscribe = bookmark.subscribe(() => {
            if (!current()) return;
            const code = bookmark.getSnapshot().restriction?.code;
            if (code === denied) return;
            denied = code;
            if (code === "unauthorized") onPermissionDenied?.(401);
            else if (code === "forbidden") onPermissionDenied?.(403);
            else if (code === "not-found") onPermissionDenied?.(404);
          });
          const assertWritable = () => {
            if (!current() || signal.aborted)
              throw new CacheReadError("obsolete");
            const state = bookmark.getSnapshot();
            if (state.restriction) throw state.restriction;
            if (!state.ready || state.localFailure)
              throw new ReadingBookmarkLocalFailure();
          };
          writer.current = {
            bookmark,
            async save(request) {
              if (!current() || signal.aborted)
                throw new CacheReadError("obsolete");
              // save() deliberately catches disk failures and no-ops restrictions.
              // Its snapshot, not promise fulfillment, proves local acceptance.
              await bookmark.save({
                ...request,
                document_revision: bookmark.documentRevision,
              });
              assertWritable();
            },
            dispose() {
              unsubscribe();
              bookmark.dispose();
            },
          };
          await bookmark.open();
          if (!current()) return;
          assertWritable();
        } else {
          const legacy = createReadingProgressWriter({
            storage,
            binding: frozenBinding,
            origin: "mobile",
            onPermissionDenied,
            send: (request, activeSignal) =>
              contentProgressApi.putProgress(request, { signal: activeSignal }),
          });
          writer.current = {
            async save(request) {
              await legacy.save({ ...request, source_type: sourceType });
            },
            dispose() {},
          };
        }
        if (!current() || signal.aborted) return;
        setErrorDescriptor(null);
        setArticle(art);
        setProgress({ ...prog, current_index: resumeIndex });
        currentIndexRef.current = resumeIndex;
        flatSentenceCountRef.current = total;

        if (isPreparedSentenceStudyComplete(prog, sourceId, total)) {
          updateView("COMPLETED");
          void loadCompletion({
            learningLanguage,
            sourceId,
            totalSentences: total,
            isCurrent: current,
            onDenied: onPermissionDenied,
          });
          return;
        }

        setCurrentIndex(resumeIndex);
        resetStudyStartTime();
        updateView("STUDYING");
      } catch (error) {
        if (!current()) return;
        reportSharedActionFailure(error, {
          operation: "sentence_study.session.load",
        });
        setErrorDescriptor(
          describeMessage(
            "learning:sentenceStudy.errors.sessionUnavailableMessage",
          ),
        );
        updateView("ERROR");
      }
    },
    [
      binding.scope,
      captureSessionGuard,
      onPermissionDenied,
      loadCompletion,
      resetStudyStartTime,
      learningLanguage,
      seed,
      sourceId,
      sourceType,
      updateView,
    ],
  );

  const persistContentProgress = useCallback(
    async (index: number) => {
      const current = captureSessionGuard();
      const owner = writer.current;
      if (!current()) return;
      if (
        !owner ||
        !Number.isFinite(index) ||
        flatSentenceCountRef.current === 0
      )
        throw new ReadingBookmarkLocalFailure();
      const boundedIndex = Math.max(
        0,
        Math.min(Math.floor(index), flatSentenceCountRef.current - 1),
      );
      await owner.save({
        source_type: sourceType,
        source_id: sourceId,
        anchor: { kind: "sentence", index: boundedIndex },
      });
    },
    [captureSessionGuard, sourceId, sourceType],
  );

  const reportStudyActivity = useCallback(
    (dwellTimeMs: number) => {
      const current = captureSessionGuard();
      if (!current()) return;
      activityBuffer.record(
        startTimeRef.current,
        startTimeRef.current + dwellTimeMs,
      );
      void activityBuffer
        .flush(
          {
            source_type: sourceType,
            source_id: sourceId,
            mode: "sentence_study",
            update_resume: false,
          },
          (request) =>
            runWithRequestDeadline(
              (signal) => contentProgressApi.postActivity(request, { signal }),
              15_000,
            ),
          activityCurrent,
        )
        .catch((error) => {
          if (!current()) return;
          reportSharedActionFailure(error, {
            operation: "sentence_study.activity.save",
            severity: "warning",
          });
        });
    },
    [
      activityBuffer,
      activityCurrent,
      captureSessionGuard,
      sourceId,
      sourceType,
    ],
  );

  const flushCurrentStudyState = useCallback(
    (options: { resetStartTime?: boolean } = {}) => {
      const total = flatSentenceCountRef.current;
      if (!sourceId || total <= 0) {
        return;
      }

      const boundedIndex = Math.max(
        0,
        Math.min(Math.floor(currentIndexRef.current), total - 1),
      );
      // Bound Study commits each genuine advancement before publication. An
      // exit/background flush must not re-save an old viewport over an accepted
      // answer or another Reading owner's intentional backward navigation.
      const owner = writer.current;
      if (owner && !owner.bookmark) {
        const current = captureSessionGuard();
        // Preserve unbound legacy cleanup under its captured old scope. Its
        // writer fences HTTP independently; never defer a writer.current lookup
        // that could accidentally target a replacement owner.
        void owner
          .save({
            source_type: sourceType,
            source_id: sourceId,
            anchor: { kind: "sentence", index: boundedIndex },
          })
          .catch((error) => {
            if (current())
              reportSharedActionFailure(error, {
                operation: "sentence_study.progress.save",
                severity: "warning",
              });
          });
      }

      if (viewRef.current !== "STUDYING") {
        return;
      }

      const now = Date.now();
      reportStudyActivity(now - startTimeRef.current);
      startTimeRef.current = now;
      if (options.resetStartTime) {
        setStartTime(now);
      }
    },
    [captureSessionGuard, reportStudyActivity, sourceId, sourceType],
  );

  const recordLookup = useCallback(
    async (word: string) => {
      const current = captureItemGuard();
      const sentence = currentSentence?.text;
      if (
        !current() ||
        !learningLanguage ||
        !canonicalizeText(word, learningLanguage) ||
        !sentence
      )
        return false;
      const { canonicalText: term, itemType } = identifyLexicalItem(
        word,
        learningLanguage,
      );
      const setClicks = itemType === "phrase" ? setPhraseClicks : setWordClicks;
      setClicks((clicks) =>
        clicks.includes(term) ? clicks : [...clicks, term],
      );
      await sentenceStudyApi.recordReviewEvidence({
        source_id: sourceId,
        learning_language: learningLanguage,
        content_language: contentLanguage,
        content_revision: contentRevision,
        sentence_index: currentIndex,
        sentence_text: sentence,
        reason: "lookup",
        highlighted_items: [term],
        difficulty_type: "vocabulary",
      });
      return current();
    },
    [
      captureItemGuard,
      sourceId,
      learningLanguage,
      contentLanguage,
      contentRevision,
      currentIndex,
      currentSentence?.text,
    ],
  );

  const advance = useCallback(
    async (result: "clear" | "unclear", savedProgress?: StudyProgress) => {
      const current = captureSessionGuard();
      if (!current()) return false;
      const nextIndex = currentIndexRef.current + 1;
      if (writer.current?.bookmark) {
        await persistContentProgress(
          Math.min(nextIndex, flatSentences.length - 1),
        );
        if (!current()) return false;
      }

      // Both learning evidence and the canonical local bookmark are committed.
      setProgress(
        (prev) =>
          savedProgress ?? {
            ...prev,
            studied_count: prev.studied_count + 1,
            current_index: nextIndex,
            clear_count:
              result === "clear" ? prev.clear_count + 1 : prev.clear_count,
            unclear_count:
              result === "unclear"
                ? prev.unclear_count + 1
                : prev.unclear_count,
          },
      );

      if (nextIndex < flatSentences.length) {
        currentIndexRef.current = nextIndex;
        setCurrentIndex(nextIndex);
        if (!writer.current?.bookmark)
          void persistContentProgress(nextIndex).catch((error) => {
            if (current())
              reportSharedActionFailure(error, {
                operation: "sentence_study.progress.save",
                severity: "warning",
              });
          });
        // Reset interaction state
        setWordClicks([]);
        setPhraseClicks([]);
        resetStudyStartTime();
      } else {
        if (!writer.current?.bookmark)
          void persistContentProgress(flatSentences.length - 1).catch(
            (error) => {
              if (current())
                reportSharedActionFailure(error, {
                  operation: "sentence_study.progress.save",
                  severity: "warning",
                });
            },
          );
        // The answer is already saved. A failed summary is a separate read.
        updateView("COMPLETED");
        void loadCompletion({
          learningLanguage,
          sourceId,
          totalSentences: flatSentences.length,
          isCurrent: current,
          onDenied: onPermissionDenied,
        });
      }
      pendingAdvance.current = null;
      return true;
    },
    [
      flatSentences,
      resetStudyStartTime,
      persistContentProgress,
      sourceId,
      updateView,
      captureSessionGuard,
      loadCompletion,
      onPermissionDenied,
    ],
  );

  const handleClear = useCallback(
    async (response: SentenceStudyAnswer = { initial_response: "clear" }) => {
      const current = captureSessionGuard();
      if (
        !current() ||
        !learningLanguage ||
        answering.current ||
        currentIndex !== currentIndexRef.current ||
        viewRef.current !== "STUDYING"
      )
        return false;
      const attempt = {};
      answering.current = attempt;
      try {
        let accepted = pendingAdvance.current;
        if (!accepted) {
          const dwellTime = Date.now() - startTimeRef.current;
          const saved = await sentenceStudyApi.recordLearning({
            source_type: sourceType,
            source_id: sourceId,
            learning_language: learningLanguage,
            content_language: contentLanguage,
            content_revision: contentRevision,
            sentence_index: currentIndex,
            sentence_text: currentSentence?.text,
            ...response,
            word_clicks: wordClicks,
            phrase_clicks: phraseClicks,
            dwell_time_ms: dwellTime,
            word_count: currentSentence?.text?.split(" ").length || 0,
          });
          if (!current()) return false;
          accepted = {
            index: currentIndex,
            result:
              response.initial_response === "unclear" ? "unclear" : "clear",
            progress: saved?.progress,
          };
          pendingAdvance.current = accepted;
          reportStudyActivity(dwellTime);
        }
        return await advance(accepted.result, accepted.progress);
      } catch (error) {
        if (!current()) return false;
        throw error;
      } finally {
        if (answering.current === attempt) answering.current = null;
      }
    },
    [
      sourceId,
      learningLanguage,
      contentLanguage,
      contentRevision,
      currentIndex,
      currentSentence,
      wordClicks,
      phraseClicks,
      advance,
      reportStudyActivity,
      captureSessionGuard,
      sourceType,
    ],
  );

  useEffect(() => {
    const unsubscribe = getPlatformAdapter()?.visibility?.onVisibilityChange(
      (isVisible) => {
        if (isVisible) {
          if (viewRef.current === "STUDYING") {
            resetStudyStartTime();
          }
          return;
        }

        flushCurrentStudyState({ resetStartTime: true });
      },
    );

    return () => {
      unsubscribe?.();
    };
  }, [flushCurrentStudyState, resetStudyStartTime]);

  useEffect(() => {
    alive.current = true;
    sessionEpoch.current += 1;
    const controller = new AbortController();
    void init(controller.signal);
    return () => {
      flushCurrentStudyState();
      const retired = writer.current;
      writer.current = null;
      alive.current = false;
      sessionEpoch.current += 1;
      controller.abort();
      retired?.dispose();
      pendingAdvance.current = null;
      answering.current = null;
    };
  }, [init, flushCurrentStudyState]);

  // Fetch collocations when current sentence changes
  useEffect(() => {
    if (learningLanguage !== "en" || !currentSentence?.text) {
      setCollocationResult({ sentenceText: "", collocations: [] });
      return;
    }

    const sentenceText = currentSentence.text;
    const current = captureSessionGuard();
    let cancelled = false;
    const fetchCollocations = async () => {
      try {
        const data = await sentenceStudyApi.detectCollocations(sentenceText);
        if (!cancelled && current()) {
          setCollocationResult({
            sentenceText,
            collocations: data.collocations || [],
          });
        }
      } catch (error) {
        if (!cancelled && current()) {
          reportSharedActionFailure(error, {
            operation: "sentence_study.collocations.load",
            severity: "warning",
          });
        }
      }
    };

    fetchCollocations();

    return () => {
      cancelled = true;
    };
  }, [currentSentence?.text, captureSessionGuard, learningLanguage]);

  return {
    view,
    learningLanguage,
    contentLanguage,
    article,
    errorDescriptor,
    progress,
    currentSentence,
    currentIndex,
    totalSentences: flatSentences.length,
    recordLookup,
    handleClear,
    // Completed Data
    completion,
    retryCompletion,
    collocations,
    captureSessionGuard,
    captureItemGuard,
  };
}
