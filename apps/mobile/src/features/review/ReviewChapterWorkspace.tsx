import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pressable, Text, View } from "react-native";
import { useIsFocused, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  parseReviewChapterLocation,
  reviewLexicalTerm,
  useReviewChapterSession,
  useReadingTargetReview,
} from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { ReadingSideEntry } from "../reading/native/ReadingSideEntry";
import { ReadingReviewHighlightNavigation } from "../reading/native/ReadingReviewHighlightNavigation";
import { ReviewChapterSidebar } from "./ReviewChapterSidebar";

type Route = NonNullable<ReturnType<typeof parseReviewChapterLocation>>;
type Session = ReturnType<typeof useReviewChapterSession>;
type TargetReview = ReturnType<typeof useReadingTargetReview>;
interface ChapterContextValue {
  route: Route;
  session: Session;
  targetReview: TargetReview;
  agendaOpen: boolean;
  setAgendaOpen: (open: boolean) => void;
  dockHeight: number;
  setDockHeight: (height: number) => void;
}
const Context = createContext<ChapterContextValue | null>(null);
export const useMobileReviewChapter = () => useContext(Context);

export function MobileReviewChapterWorkspace({
  route,
  children,
}: {
  route: Route;
  children: ReactNode;
}) {
  const router = useRouter();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const focused = useIsFocused();
  // Both the visible and staged reader must measure the same usable viewport.
  // Keep the actual inset when a new chapter takes over the dock.
  const [dockHeight, setDockHeight] = useState(80);
  const [agendaOpen, setAgendaOpen] = useState(false);
  const session = useReviewChapterSession({
    cache: getMobileClientCache(),
    preload: focused && !route.invalid,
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
    enabled:
      !unresolved &&
      !session.data.currentKnown &&
      Boolean(current?.task.eligible),
  });
  // The route already identifies the chapter. Let its reader load the material
  // while the session resolves the selection, behind the reader's single cover.
  const invalidSelection = route.invalid || session.data.invalidSelection;
  const waitingForSelection = !invalidSelection && session.data.isLoading;
  if (unresolved || (!current && !waitingForSelection)) {
    const readFailed =
      !unresolved && !invalidSelection && !session.data.selectionReadComplete;
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: colors.surface.canvas,
        }}
      >
        <Text
          style={{
            color: colors.text.secondary,
            paddingHorizontal: 24,
            textAlign: "center",
          }}
        >
          {t(
            unresolved
              ? "learning:reviewWorkspace.unresolvedMessage"
              : invalidSelection
                ? "learning:reviewWorkspace.selectionUnavailable"
                : readFailed
                  ? "learning:reviewHub.listLoadFailed"
                  : session.data.completed
                    ? "learning:reviewWorkspace.finished"
                    : "learning:reviewWorkspace.empty",
          )}
        </Text>
        <Pressable onPress={() => router.replace(route.returnTo as never)}>
          <Text style={{ padding: 16, color: colors.action.primaryBg }}>
            {t("learning:reviewWorkspace.back")}
          </Text>
        </Pressable>
        {readFailed ? (
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              void session.actions.refresh().catch(() => undefined)
            }
          >
            <Text style={{ padding: 16, color: colors.action.primaryBg }}>
              {t("common:actions.retry")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
  return (
    <Context.Provider
      value={{
        route,
        session,
        targetReview,
        dockHeight,
        setDockHeight,
        agendaOpen,
        setAgendaOpen,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function MobileReviewChapterDock({
  title,
  savingMastery,
  onMarkKnown,
  materialReady,
  targetOccurrenceMissing,
  positionReady,
  isPositionReady,
  onRetryMaterial,
}: {
  title: string;
  savingMastery: boolean;
  onMarkKnown: (text: string) => void;
  materialReady: boolean;
  targetOccurrenceMissing: boolean;
  positionReady: boolean;
  isPositionReady: () => boolean;
  onRetryMaterial: () => void;
}) {
  const {
    route,
    session,
    targetReview,
    dockHeight,
    setDockHeight,
    agendaOpen: open,
    setAgendaOpen: setOpen,
  } = useMobileReviewChapter()!;
  const router = useRouter();
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const insets = useSafeAreaInsets();
  const [actionFailed, setActionFailed] = useState(false);
  const submitting = useRef(false);
  const current = session.data.current!;
  const selection = useMemo(() => ({}), [current.task.key, current.task.cycle]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const accepted = session.data.currentCompleted || targetReview.data.accepted;
  const retired = session.data.currentKnown;
  const busy =
    savingMastery || targetReview.data.busy || session.data.advancing;
  const readOnly = !retired && !current.task.eligible && !accepted;
  const ended = session.data.completed || session.data.endedWithSkippedTargets;
  const skipTarget =
    targetOccurrenceMissing && !accepted && !readOnly && !ended;
  const unavailable = targetReview.data.ready && !materialReady && !accepted;
  const canRetryPreparation = Boolean(targetReview.data.error || unavailable);
  const disabled =
    !ended &&
    (busy ||
      (!retired &&
        !accepted &&
        !canRetryPreparation &&
        !skipTarget &&
        (!materialReady || !positionReady)));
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
      ended ||
      selectionRef.current !== selection
    )
      return;
    submitting.current = true;
    setActionFailed(false);
    try {
      if (retired) {
        await session.actions.removeKnown(reviewLexicalTerm(current));
      } else if (accepted) {
        await session.actions.advance();
      } else if (canRetryPreparation) {
        if (unavailable) onRetryMaterial();
        await targetReview.actions.retry();
      } else if (skipTarget) {
        await session.actions.skipCurrent();
      } else if (materialReady && positionReady && isPositionReady()) {
        await session.actions.advance(
          async () =>
            (await targetReview.actions.complete()) &&
            selectionRef.current === selection,
        );
      }
    } catch {
      if (selectionRef.current === selection) setActionFailed(true);
    } finally {
      submitting.current = false;
    }
  };

  return (
    <>
      <ReadingSideEntry
        testID="review-chapter-sidebar-open"
        label={t("learning:reviewWorkspace.agenda")}
        countLabel={
          session.data.hasMore
            ? "…"
            : formatter.formatNumber(session.data.items.length)
        }
        expanded={open}
        onPress={() => setOpen(true)}
      />
      <View
        testID="review-chapter-side-controls"
        style={{
          position: "absolute",
          right: Math.max(16, insets.right),
          bottom: dockHeight + 8,
        }}
      >
        <ReadingReviewHighlightNavigation
          kind="task"
          busy={busy}
          onPrevious={
            session.data.previousTask
              ? () => session.actions.select(session.data.previousTask!)
              : undefined
          }
          onNext={
            session.data.nextTask
              ? () => session.actions.select(session.data.nextTask!)
              : undefined
          }
        />
      </View>
      <View
        testID="review-chapter-dock"
        onLayout={(event) =>
          setDockHeight(Math.ceil(event.nativeEvent.layout.height))
        }
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          paddingStart: Math.max(16, insets.left),
          paddingEnd: Math.max(16, insets.right),
          paddingTop: 12,
          paddingBottom: 8,
          gap: 6,
          backgroundColor: colors.surface.canvas,
          borderTopWidth: 1,
          borderColor: colors.border.subtle,
        }}
      >
        {ended || readOnly || skipTarget ? (
          <Text
            accessibilityRole="text"
            testID="review-chapter-status"
            style={{
              color: colors.text.secondary,
              textAlign: "center",
              fontSize: 13,
            }}
          >
            {ended
              ? t(
                  session.data.endedWithSkippedTargets
                    ? "learning:reviewWorkspace.finishedWithSkipped"
                    : route.scope.unit_id
                      ? "learning:reviewWorkspace.finished"
                      : "learning:reviewWorkspace.finishedSelection",
                )
              : skipTarget
                ? t("learning:reviewWorkspace.occurrenceUnavailable", {
                    target: current.text,
                  })
                : t("learning:reviewWorkspace.readOnly")}
          </Text>
        ) : null}
        {!readOnly || ended ? (
          <Pressable
            testID={
              skipTarget ? "review-target-skip" : "review-target-continue"
            }
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={
              ended
                ? () => router.replace(route.returnTo as never)
                : () => void continueReview()
            }
            style={{
              minHeight: 52,
              paddingHorizontal: 12,
              paddingVertical: 10,
              borderRadius: 10,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.action.primaryBg,
              opacity: disabled ? 0.4 : 1,
            }}
          >
            <Text
              style={{
                fontSize: 13,
                fontWeight: "600",
                textAlign: "center",
                color: colors.text.inverse,
              }}
            >
              {t(
                ended
                  ? "learning:reviewWorkspace.back"
                  : failed || unavailable
                    ? "common:actions.retry"
                    : skipTarget
                      ? "learning:reviewWorkspace.skipTarget"
                      : "common:actions.continue",
              )}
            </Text>
          </Pressable>
        ) : null}
        {!ended && (failed || unavailable) ? (
          <Text
            accessibilityRole="alert"
            style={{ color: colors.status.errorFg }}
          >
            {t(
              unavailable
                ? "learning:reviewWorkspace.locatorUnavailable"
                : "learning:reviewHub.unavailableMessage",
            )}
          </Text>
        ) : null}
      </View>
      <ReviewChapterSidebar
        visible={open}
        title={title}
        items={session.data.items}
        selectedId={current.id}
        busy={busy}
        onMarkKnown={onMarkKnown}
        isLoading={session.data.isRefreshing}
        error={session.data.error}
        hasMore={session.data.hasMore}
        onLoadMore={session.actions.loadMore}
        onRetry={() => void session.actions.refresh()}
        onSelect={session.actions.select}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
