import { useEffect, useState, type ReactNode } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAnimatedRef } from "react-native-reanimated";
import { BookOpen, FileUp } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../../components/ui/DirectionalIcons";
import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import { AiConsentScreen } from "../../ai-consent/AiConsentScreen";
import type { useAiConsent } from "../../ai-consent/useAiConsent";
import { MobileContentUploadProgressCard } from "../../content-upload/MobileContentUploadProgressBubble";
import { useMobileContentUploads } from "../../content-upload/MobileContentUploadProvider";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { HomeSetupPager, type SetupPage } from "./HomeSetupPager";
import { HomeSetupPodcasts } from "./HomeSetupPodcasts";

const BOOK_READY_DELAY_MS = 900;
const stepNumber = { book: 1, podcasts: 2, "ai-consent": 3 } as const;

const styles = createThemedStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.surface.canvas },
  column: { alignSelf: "center", width: "100%", maxWidth: 500 },
  step: { flex: 1 },
  gutter: { paddingHorizontal: 18 },
  progress: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  toolbar: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    marginTop: 8,
    marginBottom: 12,
  },
  backSlot: { width: 44 },
  segment: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border.default,
  },
  reachedSegment: { backgroundColor: colors.action.primaryBg },
  count: {
    color: colors.text.secondary,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
    marginStart: 4,
  },
  bookContent: { flexGrow: 1, justifyContent: "center", paddingVertical: 16 },
  card: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 24,
    borderCurve: "continuous",
    padding: 20,
  },
  bookCard: { gap: 16 },
  podcastCard: { flex: 1, paddingVertical: 12 },
  bookIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: colors.surface.raised,
    alignItems: "center",
    justifyContent: "center",
  },
  introduction: { gap: 6 },
  title: {
    flexShrink: 1,
    color: colors.text.primary,
    fontSize: 24,
    fontWeight: "700",
  },
  guidance: { color: colors.text.secondary, fontSize: 15, lineHeight: 22 },
  back: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  choose: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: colors.action.primaryBg,
  },
  chooseLabel: {
    color: colors.action.primaryFg,
    fontSize: 15,
    fontWeight: "600",
    flexShrink: 1,
  },
  next: {
    minHeight: 48,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 6,
  },
  nextLabel: {
    color: colors.text.secondary,
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
}));

type Props = {
  step: SetupPage;
  totalSteps: 2 | 3;
  consent: ReturnType<typeof useAiConsent>;
  active: boolean;
  bookAdded: boolean;
  hasBook: boolean;
  hasPodcast: boolean;
  onStep: (step: SetupPage) => void;
  onBookReady: () => void;
  onFinish: () => void;
  onExit?: () => void;
};

export function HomeSetupGuide({
  step,
  totalSteps,
  consent,
  active,
  bookAdded,
  hasBook,
  hasPodcast,
  onStep,
  onBookReady,
  onFinish,
  onExit,
}: Props) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  const {
    cancelReadingBatch,
    chooseFiles,
    snapshot,
    clearSettled,
    pause,
    reselect,
    resume,
    retry,
  } = useMobileContentUploads();
  const [picking, setPicking] = useState(false);
  const [earlierStep, setEarlierStep] = useState<SetupPage | null>(null);
  const [importPending, setImportPending] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const podcastControls = useAnimatedRef<View>();
  const shownStep = earlierStep ?? step;
  const canNavigate =
    active &&
    !picking &&
    (shownStep !== "podcasts" || !importPending) &&
    (shownStep !== "ai-consent" || (!consent.pending && !previewOpen));
  const [keyboardVisible, setKeyboardVisible] = useState(() =>
    Keyboard.isVisible(),
  );
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () =>
      setKeyboardVisible(true),
    );
    const hide = Keyboard.addListener("keyboardDidHide", () =>
      setKeyboardVisible(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const uploadedBook = snapshot.items.some(
    (item) => item.contentKind === "reading" && item.phase === "ready",
  );
  const bookConfirmed = bookAdded || hasBook || uploadedBook;

  useEffect(() => {
    if (!active || step === "ai-consent") return;
    if (uploadedBook && !snapshot.isActive && snapshot.failedCount === 0) {
      // Keep the completion card mounted until the book step has been replaced.
      if (bookAdded) {
        clearSettled();
        return;
      }
      if (step === "podcasts") {
        onBookReady();
        return;
      }
      const timer = setTimeout(onBookReady, BOOK_READY_DELAY_MS);
      return () => clearTimeout(timer);
    }
    // Replay always opens the book step, even if the shelf updates on entry.
    if (step === "book" && hasBook && snapshot.totalCount === 0 && !onExit)
      onBookReady();
  }, [
    active,
    bookAdded,
    clearSettled,
    hasBook,
    onBookReady,
    onExit,
    snapshot,
    step,
    uploadedBook,
  ]);

  const pickBook = async () => {
    if (picking) return;
    setPicking(true);
    try {
      await chooseFiles("reading");
    } finally {
      setPicking(false);
    }
  };
  const goTo = (next: SetupPage) => {
    if (!canNavigate || next === shownStep) return;
    Keyboard.dismiss();
    // Backward paging is a review, not a rewind of the saved setup checkpoint.
    if (stepNumber[next] < stepNumber[step]) {
      setEarlierStep(next);
      return;
    }
    setEarlierStep(null);
    if (next === step) return;
    if (next === "podcasts" && bookConfirmed) onBookReady();
    else onStep(next);
  };
  const uploadFeedback = (
    <MobileContentUploadProgressCard
      inline
      snapshot={snapshot}
      onCancelReadingBatch={cancelReadingBatch}
      onChooseFiles={() => void pickBook()}
      onDismiss={clearSettled}
      onPause={pause}
      onReselect={reselect}
      onResume={resume}
      onRetry={retry}
    />
  );
  const current = stepNumber[shownStep];
  const back =
    shownStep === "book"
      ? onExit
      : () => goTo(shownStep === "podcasts" ? "book" : "podcasts");
  const progress = (
    <View style={style.gutter}>
      <View style={[style.column, style.toolbar]}>
        <View style={style.backSlot}>
          {back ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("common:actions.back")}
              disabled={!canNavigate}
              testID={
                shownStep === "podcasts"
                  ? "mobile-home-setup-back-to-book"
                  : undefined
              }
              onPress={back}
              style={style.back}
            >
              <BackArrowIcon size={20} color={colors.text.primary} />
            </TouchableOpacity>
          ) : null}
        </View>
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: totalSteps, now: current }}
          testID="mobile-home-setup-progress"
          style={style.progress}
        >
          {Array.from({ length: totalSteps }, (_, index) => (
            <View
              key={index}
              style={[style.segment, index < current && style.reachedSegment]}
            />
          ))}
          <Text style={style.count}>
            {`${formatter.formatNumber(current)} / ${formatter.formatNumber(totalSteps)}`}
          </Text>
        </View>
      </View>
    </View>
  );

  const learningContent = (body: ReactNode) => (
    <View
      style={[
        style.gutter,
        style.step,
        { paddingBottom: keyboardVisible ? 6 : insets.bottom + 8 },
      ]}
    >
      <View style={[style.column, style.step]}>{body}</View>
    </View>
  );
  const book = learningContent(
    <ScrollView
      contentContainerStyle={style.bookContent}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[style.card, style.bookCard]}>
        <View style={style.bookIcon}>
          <BookOpen size={25} color={colors.text.primary} />
        </View>
        <View style={style.introduction}>
          <Text
            accessibilityRole="header"
            style={style.title}
            testID="mobile-home-setup-book-heading"
          >
            {t("navigation:dashboard.setup.addBook")}
          </Text>
          <Text style={style.guidance}>
            {t("sources:uploads.drop.supportedA11y")}
          </Text>
        </View>
        {snapshot.totalCount > 0 ? (
          uploadFeedback
        ) : (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityState={{ disabled: picking }}
            disabled={picking}
            style={style.choose}
            testID="mobile-home-setup-choose-book"
            onPress={() => void pickBook()}
          >
            <FileUp size={18} color={colors.action.primaryFg} />
            <Text style={style.chooseLabel}>
              {t("navigation:dashboard.setup.chooseBookFile")}
            </Text>
          </TouchableOpacity>
        )}
      </View>
      <TouchableOpacity
        accessibilityRole="button"
        style={style.next}
        testID="mobile-home-setup-find-podcasts"
        onPress={() => goTo("podcasts")}
      >
        <Text style={style.nextLabel}>
          {t(
            snapshot.totalCount > 0
              ? "navigation:dashboard.setup.findPodcasts"
              : "navigation:dashboard.setup.skipBook",
          )}
        </Text>
        <ForwardArrowIcon size={16} color={colors.text.secondary} />
      </TouchableOpacity>
    </ScrollView>,
  );
  const podcasts = learningContent(
    <View style={[style.card, style.podcastCard]}>
      <Text
        accessibilityRole="header"
        style={style.title}
        testID="mobile-home-setup-podcasts-heading"
      >
        {t("navigation:dashboard.setup.findPodcasts")}
      </Text>
      <HomeSetupPodcasts
        active={active && shownStep === "podcasts"}
        keyboardVisible={keyboardVisible}
        canFinish={bookConfirmed || hasPodcast}
        controlsRef={podcastControls}
        onImportPendingChange={setImportPending}
        uploadFeedback={
          snapshot.isActive || snapshot.failedCount > 0 ? uploadFeedback : null
        }
        onFinish={totalSteps === 3 ? () => goTo("ai-consent") : onFinish}
      />
    </View>,
  );

  return (
    <MobileTabScreen testID="mobile-home-screen">
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        enabled={shownStep !== "ai-consent"}
        style={style.screen}
      >
        <HomeSetupPager
          step={shownStep}
          totalSteps={totalSteps}
          canSwipe={canNavigate}
          swipeExclusion={
            shownStep === "podcasts" ? podcastControls : undefined
          }
          onStep={goTo}
          header={shownStep === "ai-consent" && previewOpen ? null : progress}
          content={{
            book,
            podcasts,
            "ai-consent": (
              <AiConsentScreen
                consent={consent}
                finish={onFinish}
                embedded
                onPreviewChange={setPreviewOpen}
              />
            ),
          }}
        />
      </KeyboardAvoidingView>
    </MobileTabScreen>
  );
}
