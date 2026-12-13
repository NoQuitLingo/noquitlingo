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
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  parseReviewChapterLocation,
  useReviewChapterSession,
  useReadingTargetReview,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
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
  const session = useReviewChapterSession({
    cache: getMobileClientCache(),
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
  // The route already identifies the chapter. Let its reader load the material
  // while the session resolves the selection, behind the reader's single cover.
  const waitingForSelection =
    !route.invalid &&
    !session.data.invalidSelection &&
    !session.data.error &&
    (session.data.isLoading ||
      session.data.isRefreshing ||
      session.data.hasMore);
  if (unresolved || (!current && !waitingForSelection))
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
              : route.invalid || session.data.invalidSelection
                ? "learning:reviewWorkspace.selectionUnavailable"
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
        {session.data.error ? (
          <Pressable onPress={() => void session.actions.refresh()}>
            <Text style={{ padding: 16, color: colors.action.primaryBg }}>
              {t("common:actions.retry")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  return (
    <Context.Provider value={{ route, session, targetReview }}>
      {children}
    </Context.Provider>
  );
}

export function MobileReviewChapterDock({
  title,
  materialReady,
  positionReady,
  isPositionReady,
  onRetryMaterial,
  onBottomInsetChange,
}: {
  title: string;
  materialReady: boolean;
  positionReady: boolean;
  isPositionReady: () => boolean;
  onRetryMaterial: () => void;
  onBottomInsetChange: (height: number) => void;
}) {
  const { route, session, targetReview } = useMobileReviewChapter()!;
  const router = useRouter();
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [dockHeight, setDockHeight] = useState(80);
  const [actionFailed, setActionFailed] = useState(false);
  const submitting = useRef(false);
  const current = session.data.current!;
  const selection = useMemo(() => ({}), [current.task.key, current.task.cycle]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const accepted = session.data.currentCompleted || targetReview.data.accepted;
  const busy = targetReview.data.busy || session.data.advancing;
  const readOnly = !current.task.eligible && !accepted;
  const unavailable = targetReview.data.ready && !materialReady && !accepted;
  const canRetryPreparation = Boolean(targetReview.data.error || unavailable);
  const disabled =
    !session.data.completed &&
    (busy ||
      (!accepted &&
        !canRetryPreparation &&
        (!materialReady || !positionReady)));
  const failed = Boolean(
    actionFailed || targetReview.data.error || session.data.advanceError,
  );
  useEffect(() => {
    setActionFailed(false);
  }, [current.task.key, current.task.cycle]);
  useEffect(() => {
    onBottomInsetChange(dockHeight + 64);
  }, [dockHeight, onBottomInsetChange]);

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
        {session.data.completed || readOnly ? (
          <Text
            accessibilityRole="text"
            testID="review-chapter-status"
            style={{
              color: colors.text.secondary,
              textAlign: "center",
              fontSize: 13,
            }}
          >
            {t(
              session.data.completed
                ? "learning:reviewWorkspace.finished"
                : "learning:reviewWorkspace.readOnly",
            )}
          </Text>
        ) : null}
        {!readOnly || session.data.completed ? (
          <Pressable
            testID="review-target-continue"
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={
              session.data.completed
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
                session.data.completed
                  ? "learning:reviewWorkspace.back"
                  : failed || unavailable
                    ? "common:actions.retry"
                    : "common:actions.continue",
              )}
            </Text>
          </Pressable>
        ) : null}
        {failed || unavailable ? (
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
