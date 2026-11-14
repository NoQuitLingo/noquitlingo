import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  reviewApi,
  type ReviewContextResponse,
  type ReadingReviewTarget,
} from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useNavigate } from "react-router-dom";
import {
  useReviewChapterSession,
  useReviewQueue,
  parseReviewChapterLocation,
  filterReviewChapterEntries,
  buildReviewObservationAnalyticsEvent,
  type ReviewQueueObservation,
} from "@lumoralingo/shared";
import { recordReviewObservationActivity } from "@lumoralingo/shared/current-activity";
import { getWebClientCache } from "../../lib/webClientCache";
import { useGlobalState } from "../../context/GlobalContext";
import { trackEvent } from "../../utils/analyticsTracker";
import { browseButton, BrowseMore } from "./ReviewBrowseParts";

type Route = NonNullable<ReturnType<typeof parseReviewChapterLocation>>;
type Session = ReturnType<typeof useReviewChapterSession>;
type Sentence = ReturnType<typeof useReviewQueue>;
interface ChapterContextValue {
  route: Route;
  session: Session;
  sentence: Sentence | null;
  locator: ReviewContextResponse | null;
}
const ChapterContext = createContext<ChapterContextValue | null>(null);
export const useReviewChapterWorkspace = () => useContext(ChapterContext);

export function ReviewChapterWorkspace({
  route,
  children,
}: {
  route: Route;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const session = useReviewChapterSession({
    cache: getWebClientCache(),
    scope: route.scope,
    initialTaskKey: route.taskKey,
    initialEntryId: route.entryId,
    initialUnitId: route.unitId,
  });
  const current = route.invalid ? undefined : session.data.current;
  const {
    state: { settings },
  } = useGlobalState();
  const itemId =
    current?.task.kind === "sentence" ? current.task.item_id : undefined;
  const onObservation = useCallback((event: ReviewQueueObservation) => {
    recordReviewObservationActivity(event, "web:sentence-review");
    const analytics = buildReviewObservationAnalyticsEvent(event, "web");
    if (analytics) trackEvent(analytics);
  }, []);
  const sentence = useReviewQueue({
    enabled: itemId != null,
    itemId,
    onAdvance: session.actions.advance,
    onObservation,
    learningLanguage: settings.learningLanguage,
    explanationLocale: settings.explanationLocale,
  });
  const [context, setContext] = useState<{
    itemId: number;
    value: ReviewContextResponse;
  } | null>(null);
  const locator = context?.itemId === itemId ? (context?.value ?? null) : null;
  const [contextAttempt, setContextAttempt] = useState(0);
  useEffect(() => {
    if (itemId == null) return;
    const controller = new AbortController();
    void reviewApi
      .getContext(itemId, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setContext({ itemId, value });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setContext({
            itemId,
            value: {
              target_sentence: current?.context ?? "",
              locator_status: "unavailable",
            },
          });
      });
    return () => controller.abort();
  }, [itemId, contextAttempt, current?.context]);
  if (current && locator?.locator_status === "unavailable")
    return (
      <main className="flex h-safe-viewport flex-col items-center justify-center gap-5 bg-surface-canvas p-6 text-text-primary">
        <blockquote className="max-w-2xl font-serif text-xl leading-relaxed">
          {locator.target_sentence || current.context}
        </blockquote>
        <p role="alert">{t("learning:reviewWorkspace.locatorUnavailable")}</p>
        <button
          className={browseButton}
          onClick={() => setContextAttempt((value) => value + 1)}
        >
          {t("common:actions.retry")}
        </button>
        <button
          className={browseButton}
          onClick={() => navigate(route.returnTo)}
        >
          {t("learning:reviewWorkspace.back")}
        </button>
      </main>
    );
  if (!current)
    return (
      <div className="flex h-safe-viewport flex-col items-center justify-center gap-4 bg-surface-canvas text-text-primary">
        <p>
          {t(
            route.invalid || session.data.invalidSelection
              ? "learning:reviewWorkspace.selectionUnavailable"
              : session.data.isLoading || session.data.hasMore
                ? "common:status.loading"
                : "learning:reviewWorkspace.empty",
          )}
        </p>
        <button
          className={browseButton}
          onClick={() => navigate(route.returnTo)}
        >
          {t("learning:reviewWorkspace.back")}
        </button>
        {session.data.error ? (
          <button onClick={() => void session.actions.refresh()}>
            {t("common:actions.retry")}
          </button>
        ) : null}
      </div>
    );
  return (
    <ChapterContext.Provider
      value={{
        route,
        session,
        sentence: itemId != null ? sentence : null,
        locator,
      }}
    >
      {children}
    </ChapterContext.Provider>
  );
}

export function ReviewChapterAgenda({
  title,
  articleBusy,
  articleReady,
  articleTargets,
  sentenceReady,
  savedLookupCount,
  previous,
  next,
  onJump,
  onComplete,
  onHelp,
}: {
  title: string;
  articleBusy: boolean;
  articleReady: boolean;
  articleTargets?: readonly ReadingReviewTarget[];
  sentenceReady: boolean;
  savedLookupCount: number;
  previous?: number | null;
  next?: number | null;
  onJump: (index: number) => void;
  onComplete: () => void;
  onHelp: () => void;
}) {
  const context = useReviewChapterWorkspace()!;
  const navigate = useNavigate();
  const { session, sentence } = context;
  const { t, formatter } = useI18n();
  const [open, setOpen] = useState(false);
  const current = session.data.current!;
  const pending =
    articleBusy || sentence?.isSubmitting || session.data.advancing;
  const unavailable = sentence && !sentenceReady;
  const answered = Boolean(sentence?.selectedAction);
  const accepted = session.data.completedKeys.has(current.task.key);
  const readOnly = !current.task.eligible && !answered && !accepted;
  const visible = useMemo(
    () =>
      filterReviewChapterEntries(
        session.data.items,
        current.task,
        articleTargets,
      ),
    [session.data.items, current.task, articleTargets],
  );
  const actions = (
    <>
      {session.data.completed ? (
        <p className="text-sm text-status-success-fg">
          {t("learning:reviewWorkspace.finished")}
        </p>
      ) : null}
      {session.data.completed ? (
        <button
          className={browseButton}
          onClick={() => navigate(context.route.returnTo)}
        >
          {t("learning:reviewWorkspace.back")}
        </button>
      ) : accepted ? (
        <button
          disabled={pending}
          className={browseButton}
          onClick={() => (sentence ? void sentence.handleNext() : onComplete())}
        >
          {t("common:actions.continue")}
        </button>
      ) : readOnly ? (
        <p className="text-xs text-text-muted">
          {t("learning:reviewWorkspace.readOnly")}
        </p>
      ) : sentence ? (
        <div className="flex flex-wrap gap-2">
          {answered ? (
            <button
              disabled={pending || Boolean(unavailable)}
              className={`${browseButton} bg-action-primary-bg text-text-inverse`}
              onClick={() => void sentence.handleNext()}
            >
              {t(
                sentence.advanceError
                  ? "common:actions.retry"
                  : "common:actions.continue",
              )}
            </button>
          ) : (
            <>
              <button
                disabled={pending || Boolean(unavailable)}
                className={`${browseButton} border border-border-default`}
                onClick={() => {
                  void sentence.handleAction("forgot").then((accepted) => {
                    if (accepted) onHelp();
                  });
                }}
              >
                {t("learning:sentenceReview.forgot")}
              </button>
              <button
                disabled={pending || Boolean(unavailable)}
                className={`${browseButton} bg-action-primary-bg text-text-inverse`}
                onClick={() => void sentence.handleAnswer("remembered")}
              >
                {t("learning:sentenceReview.remembered")}
              </button>
              <button
                disabled={pending || Boolean(unavailable)}
                className={`${browseButton} border border-border-default`}
                onClick={() => void sentence.handleAnswer("easy")}
              >
                {t("learning:sentenceReview.easy")}
              </button>
            </>
          )}
          {sentence.submissionError || sentence.advanceError ? (
            <p role="alert" className="text-xs text-status-error-fg">
              {t("learning:reviewHub.unavailableMessage")}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <button
            className={`${browseButton} px-2`}
            disabled={previous == null || pending}
            onClick={() => previous != null && onJump(previous)}
          >
            {t("reading:review.previous")}
          </button>
          <button
            className={`${browseButton} px-2`}
            disabled={next == null || pending}
            onClick={() => next != null && onJump(next)}
          >
            {t("reading:review.next")}
          </button>
          <button
            className={`${browseButton} bg-action-primary-bg text-text-inverse`}
            disabled={!articleReady || pending}
            onClick={onComplete}
          >
            {t("learning:reviewWorkspace.complete")}
          </button>
        </div>
      )}
      {sentence && !session.data.completed ? (
        <div className="mt-3 flex justify-between gap-2">
          <button
            className={browseButton}
            disabled={!session.data.previousTask || pending}
            onClick={() =>
              session.data.previousTask &&
              session.actions.select(session.data.previousTask)
            }
          >
            {t("reading:review.previous")}
          </button>
          <button
            className={browseButton}
            disabled={!session.data.nextTask || pending}
            onClick={() =>
              session.data.nextTask &&
              session.actions.select(session.data.nextTask)
            }
          >
            {t("reading:review.next")}
          </button>
        </div>
      ) : null}
    </>
  );
  return (
    <>
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border-default bg-surface-card p-3 pb-[calc(12px+env(safe-area-inset-bottom))] lg:hidden">
        <button
          onClick={() => setOpen(true)}
          className="mb-2 max-w-full truncate text-xs text-text-muted"
        >
          {title} ·{" "}
          {t("reading:review.lookupSaved", {
            count: savedLookupCount,
            formattedCount: formatter.formatNumber(savedLookupCount),
          })}
        </button>
        {actions}
      </div>
      <aside
        aria-label={t("learning:reviewWorkspace.agenda")}
        className={`fixed inset-x-2 bottom-24 top-24 z-30 flex flex-col overflow-hidden rounded-xl border border-border-default bg-surface-card shadow-lg ${open ? "" : "hidden"} lg:inset-x-auto lg:start-4 lg:bottom-4 lg:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)] lg:flex lg:w-72`}
      >
        <div className="border-b border-border-default p-4">
          <p className="text-xs text-text-muted">
            {t(
              sentence
                ? "learning:reviewWorkspace.sentenceTask"
                : "learning:reviewWorkspace.articleTask",
            )}
          </p>
          <h2 className="mt-1 text-lg font-semibold">{title}</h2>
          <button
            onClick={() => setOpen(false)}
            className="mt-2 text-xs lg:hidden"
          >
            {t("common:actions.close")}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {visible.map((entry) => (
            <button
              key={entry.id}
              onClick={() => {
                session.actions.select(entry);
                setOpen(false);
              }}
              aria-current={current.id === entry.id ? "true" : undefined}
              className={`mb-2 block w-full rounded-lg p-3 text-start text-sm ${current.id === entry.id ? "bg-action-primary-bg/10 ring-1 ring-action-primary-bg/30" : "bg-surface-canvas hover:bg-surface-raised"}`}
            >
              <span className="font-medium" dir="auto">
                {entry.text}
              </span>
              {entry.context !== entry.text ? (
                <p
                  className="mt-1 line-clamp-2 font-serif text-xs leading-5 text-text-muted"
                  dir="auto"
                >
                  {entry.context}
                </p>
              ) : null}
            </button>
          ))}
          <BrowseMore
            hasMore={session.data.hasMore}
            loading={session.data.isRefreshing}
            onMore={session.actions.loadMore}
          />
        </div>
        <div className="hidden border-t border-border-default p-4 lg:block">
          {!sentence ? (
            <p className="mb-3 text-xs text-text-muted">
              {t("reading:review.lookupSaved", {
                count: savedLookupCount,
                formattedCount: formatter.formatNumber(savedLookupCount),
              })}
            </p>
          ) : null}
          {actions}
        </div>
      </aside>
    </>
  );
}
