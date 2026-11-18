import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useNavigate } from "react-router-dom";
import {
  useReviewChapterSession,
  useReadingTargetReview,
  parseReviewChapterLocation,
} from "@lumoralingo/shared";
import { getWebClientCache } from "../../lib/webClientCache";
import { browseButton, BrowseMore } from "./ReviewBrowseParts";

type Route = NonNullable<ReturnType<typeof parseReviewChapterLocation>>;
type Session = ReturnType<typeof useReviewChapterSession>;
type TargetReview = ReturnType<typeof useReadingTargetReview>;
interface ChapterContextValue {
  route: Route;
  session: Session;
  targetReview: TargetReview;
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
  const unresolved = current?.material_status === "unresolved";
  const targetReview = useReadingTargetReview({
    targetId:
      !unresolved && current?.task.kind === "reading_target"
        ? String(current.task.item_id)
        : null,
    enabled: !unresolved && Boolean(current?.task.eligible),
  });
  if (!current || unresolved)
    return (
      <div className="flex h-safe-viewport flex-col items-center justify-center gap-4 bg-surface-canvas text-text-primary">
        <p className="max-w-prose px-4 text-center">
          {t(
            unresolved
              ? "learning:reviewWorkspace.unresolvedMessage"
              : route.invalid || session.data.invalidSelection
                ? "learning:reviewWorkspace.selectionUnavailable"
                : session.data.isLoading || session.data.hasMore
                  ? "common:status.loading"
                  : session.data.completed
                    ? "learning:reviewWorkspace.finished"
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
    <ChapterContext.Provider value={{ route, session, targetReview }}>
      {children}
    </ChapterContext.Provider>
  );
}

export function ReviewChapterAgenda({
  title,
  materialReady,
  positionReady,
  isPositionReady,
  onRetryMaterial,
}: {
  title: string;
  materialReady: boolean;
  positionReady: boolean;
  isPositionReady: () => boolean;
  onRetryMaterial: () => void;
}) {
  const { route, session, targetReview } = useReviewChapterWorkspace()!;
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const submitting = useRef(false);
  const current = session.data.current!;
  const selection = useMemo(() => ({}), [current.task.key, current.task.cycle]);
  const selectionRef = useRef(selection);
  useLayoutEffect(() => {
    selectionRef.current = selection;
  }, [selection]);
  const accepted = session.data.currentCompleted || targetReview.data.accepted;
  const busy = targetReview.data.busy || session.data.advancing;
  const readOnly = !current.task.eligible && !accepted;
  const unavailable = targetReview.data.ready && !materialReady && !accepted;
  const canRetryPreparation = Boolean(targetReview.data.error || unavailable);
  const disabled =
    busy ||
    (!accepted && !canRetryPreparation && (!materialReady || !positionReady));
  const failed = Boolean(
    actionFailed || targetReview.data.error || session.data.advanceError,
  );
  useEffect(() => {
    setActionFailed(false);
  }, [current.task.key, current.task.cycle]);
  const continueReview = async () => {
    if (
      submitting.current ||
      busy ||
      readOnly ||
      session.data.completed ||
      selectionRef.current !== selection
    )
      return;
    submitting.current = true;
    setActionFailed(false);
    try {
      if (accepted) {
        await session.actions.advance();
      } else if (canRetryPreparation) {
        if (unavailable) onRetryMaterial();
        await targetReview.actions.retry();
      } else if (
        materialReady &&
        positionReady &&
        isPositionReady() &&
        (await targetReview.actions.complete()) &&
        selectionRef.current === selection
      ) {
        await session.actions.advance();
      }
    } catch {
      if (selectionRef.current === selection) setActionFailed(true);
    } finally {
      submitting.current = false;
    }
  };
  const actions = (
    <>
      {session.data.completed || readOnly ? (
        <p role="status" className="mb-2 text-sm text-text-muted">
          {t(
            session.data.completed
              ? "learning:reviewWorkspace.finished"
              : "learning:reviewWorkspace.readOnly",
          )}
        </p>
      ) : null}
      {session.data.completed ? (
        <button
          className={`${browseButton} w-full bg-action-primary-bg text-text-inverse`}
          onClick={() => navigate(route.returnTo)}
        >
          {t("learning:reviewWorkspace.back")}
        </button>
      ) : !readOnly ? (
        <button
          data-testid="review-target-continue"
          className={`${browseButton} w-full bg-action-primary-bg text-text-inverse`}
          disabled={disabled}
          onClick={() => void continueReview()}
        >
          {t(
            failed || unavailable
              ? "common:actions.retry"
              : "common:actions.continue",
          )}
        </button>
      ) : null}
      {failed || unavailable ? (
        <p role="alert" className="mt-2 text-xs text-status-error-fg">
          {t(
            unavailable
              ? "learning:reviewWorkspace.locatorUnavailable"
              : "learning:reviewHub.unavailableMessage",
          )}
        </p>
      ) : null}
      {!session.data.completed ? (
        <div className="mt-3 flex justify-between gap-2">
          <button
            className={browseButton}
            disabled={!session.data.previousTask || busy}
            onClick={() =>
              session.data.previousTask &&
              session.actions.select(session.data.previousTask)
            }
          >
            {t("reading:review.previous")}
          </button>
          <button
            className={browseButton}
            disabled={!session.data.nextTask || busy}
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
          {title}
        </button>
        {actions}
      </div>
      <aside
        aria-label={t("learning:reviewWorkspace.agenda")}
        className={`fixed inset-x-2 bottom-24 top-24 z-30 flex flex-col overflow-hidden rounded-xl border border-border-default bg-surface-card shadow-lg ${open ? "" : "hidden"} lg:inset-x-auto lg:start-4 lg:bottom-4 lg:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)] lg:flex lg:w-72`}
      >
        <div className="border-b border-border-default p-4">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            onClick={() => setOpen(false)}
            className="mt-2 text-xs lg:hidden"
          >
            {t("common:actions.close")}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {session.data.items.map((entry) => (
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
          {actions}
        </div>
      </aside>
    </>
  );
}
