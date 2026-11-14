import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  reviewApi,
  type ReviewContextResponse,
  type ReadingReviewTarget,
} from "@lumoralingo/api";
import {
  parseReviewChapterLocation,
  filterReviewChapterEntries,
  useReviewChapterSession,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { useMobileReviewQueue } from "./hooks/useMobileReviewQueue";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { ReadingSideEntry } from "../reading/native/ReadingSideEntry";
import { SentenceReviewRatingButtons } from "./components/SentenceReviewParts";
import { ReadingReviewHighlightNavigation } from "../reading/native/ReadingReviewHighlightNavigation";
import { ReviewChapterSidebar } from "./ReviewChapterSidebar";

type Route = NonNullable<ReturnType<typeof parseReviewChapterLocation>>;
type Session = ReturnType<typeof useReviewChapterSession>;
type Sentence = ReturnType<typeof useMobileReviewQueue>;
interface ChapterContextValue {
  route: Route;
  session: Session;
  sentence: Sentence | null;
  locator: ReviewContextResponse | null;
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
  const itemId =
    current?.task.kind === "sentence" ? current.task.item_id : undefined;
  const sentence = useMobileReviewQueue({
    enabled: itemId != null,
    itemId,
    onAdvance: session.actions.advance,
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
      <View
        style={{
          flex: 1,
          padding: 24,
          gap: 20,
          justifyContent: "center",
          backgroundColor: colors.surface.canvas,
        }}
      >
        <Text
          style={{ fontSize: 20, lineHeight: 30, color: colors.text.primary }}
        >
          {locator.target_sentence || current.context}
        </Text>
        <Text
          accessibilityRole="alert"
          style={{ color: colors.text.secondary }}
        >
          {t("learning:reviewWorkspace.locatorUnavailable")}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => setContextAttempt((value) => value + 1)}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text style={{ color: colors.text.primary }}>
            {t("common:actions.retry")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.replace(route.returnTo as never)}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text style={{ color: colors.text.primary }}>
            {t("learning:reviewWorkspace.back")}
          </Text>
        </Pressable>
      </View>
    );
  if (!current)
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: colors.surface.canvas,
        }}
      >
        {session.data.isLoading ? (
          <ActivityIndicator color={colors.text.primary} />
        ) : (
          <Text style={{ color: colors.text.secondary }}>
            {t(
              route.invalid || session.data.invalidSelection
                ? "learning:reviewWorkspace.selectionUnavailable"
                : "learning:reviewWorkspace.empty",
            )}
          </Text>
        )}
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
    <Context.Provider
      value={{
        route,
        session,
        sentence: itemId != null ? sentence : null,
        locator,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function MobileReviewChapterDock({
  title,
  previous,
  next,
  onJump,
  onComplete,
  articleReady,
  articleTargets,
  sentenceReady,
  busy,
  lookupCount,
  onHelp,
  onBottomInsetChange,
}: {
  title: string;
  previous?: number | null;
  next?: number | null;
  onJump: (index: number) => void;
  onComplete: () => void;
  articleReady: boolean;
  articleTargets?: readonly ReadingReviewTarget[];
  sentenceReady: boolean;
  busy: boolean;
  lookupCount: number;
  onHelp: () => void;
  onBottomInsetChange: (height: number) => void;
}) {
  const chapter = useMobileReviewChapter()!;
  const router = useRouter();
  const { session, sentence } = chapter;
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [dockHeight, setDockHeight] = useState(100);
  const current = session.data.current!;
  const disabled = Boolean(
    busy || sentence?.isSubmitting || session.data.advancing,
  );
  const unavailable = Boolean(sentence && !sentenceReady);
  const accepted = session.data.completedKeys.has(current.task.key);
  const readOnly =
    !current.task.eligible && !sentence?.selectedAction && !accepted;
  const chapterEntries = filterReviewChapterEntries(
    session.data.items,
    current.task,
    articleTargets,
  );
  const button = (
    label: string,
    action: () => void,
    off = false,
    primary = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off }}
      disabled={off}
      onPress={action}
      style={{
        flex: 1,
        minHeight: 52,
        paddingHorizontal: 8,
        paddingVertical: 10,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: primary
          ? colors.action.primaryBg
          : colors.surface.raised,
        opacity: off ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          textAlign: "center",
          color: primary ? colors.text.inverse : colors.text.primary,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );

  return (
    <>
      <ReadingSideEntry
        testID="review-chapter-sidebar-open"
        label={t("learning:reviewWorkspace.agenda")}
        countLabel={
          session.data.hasMore
            ? "…"
            : formatter.formatNumber(chapterEntries.length)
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
        {sentence ? (
          <ReadingReviewHighlightNavigation
            kind="task"
            busy={disabled || unavailable}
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
        ) : (
          <ReadingReviewHighlightNavigation
            busy={disabled}
            previousTarget={previous ?? null}
            nextTarget={next ?? null}
            onJumpToSentence={onJump}
          />
        )}
      </View>
      <View
        testID="review-chapter-dock"
        onLayout={(event) => {
          const height = Math.ceil(event.nativeEvent.layout.height);
          setDockHeight(height);
          onBottomInsetChange(height + 64);
        }}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          paddingStart: Math.max(16, insets.left),
          paddingEnd: Math.max(16, insets.right),
          paddingTop: 12,
          // The reader's SafeAreaView already reserves the system bottom inset.
          paddingBottom: 8,
          gap: 6,
          backgroundColor: colors.surface.canvas,
          borderTopWidth: 1,
          borderColor: colors.border.subtle,
        }}
      >
        <View
          testID="review-chapter-actions"
          style={{ flexDirection: "row", gap: 8, alignItems: "center" }}
        >
          {session.data.completed ? (
            button(
              t("learning:reviewWorkspace.back"),
              () => router.replace(chapter.route.returnTo as never),
              false,
              true,
            )
          ) : accepted || sentence?.selectedAction ? (
            button(
              t(
                sentence?.advanceError
                  ? "common:actions.retry"
                  : "common:actions.continue",
              ),
              () => (sentence ? void sentence.handleNext() : onComplete()),
              disabled,
              true,
            )
          ) : readOnly ? (
            button(t("learning:reviewWorkspace.back"), () =>
              router.replace(chapter.route.returnTo as never),
            )
          ) : sentence ? (
            <View style={{ flex: 1 }}>
              <SentenceReviewRatingButtons
                selectedAction={null}
                isSubmitting={Boolean(sentence.isSubmitting)}
                disabled={disabled || unavailable}
                onForgot={() => {
                  void sentence.handleAction("forgot").then((ok) => {
                    if (ok) onHelp();
                  });
                }}
                onRemembered={() => void sentence.handleAnswer("remembered")}
                onEasy={() => void sentence.handleAnswer("easy")}
              />
            </View>
          ) : (
            <>
              <Text
                style={{
                  flex: 1,
                  paddingHorizontal: 8,
                  color: colors.text.secondary,
                  fontSize: 12,
                }}
              >
                {t("reading:review.lookupSaved", {
                  count: lookupCount,
                  formattedCount: formatter.formatNumber(lookupCount),
                })}
              </Text>
              {button(
                t("learning:reviewWorkspace.complete"),
                onComplete,
                !articleReady || disabled,
                true,
              )}
            </>
          )}
        </View>
        {sentence?.submissionError || sentence?.advanceError ? (
          <Text
            accessibilityRole="alert"
            style={{ color: colors.status.errorFg, fontSize: 12 }}
          >
            {t("learning:reviewHub.unavailableMessage")}
          </Text>
        ) : null}
      </View>
      <ReviewChapterSidebar
        visible={open}
        title={title}
        items={chapterEntries}
        selectedId={current.id}
        isLoading={session.data.isLoading}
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
