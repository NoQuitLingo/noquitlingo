import { useEffect, useState } from "react";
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
import { BookOpen, FileUp } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../../components/ui/DirectionalIcons";
import { MobileContentUploadProgressCard } from "../../content-upload/MobileContentUploadProgressBubble";
import { useMobileContentUploads } from "../../content-upload/MobileContentUploadProvider";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import type { HomeSetupStep } from "../useHomeSetup";
import { HomeSetupPodcasts } from "./HomeSetupPodcasts";

const BOOK_READY_DELAY_MS = 900;

const styles = createThemedStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.surface.canvas },
  viewport: { flex: 1 },
  column: { alignSelf: "center", width: "100%", maxWidth: 500 },
  step: { flex: 1 },
  progress: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  toolbar: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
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
  heading: { flexDirection: "row", alignItems: "center", gap: 4 },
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
    marginStart: -8,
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
  step: Extract<HomeSetupStep, "book" | "podcasts">;
  totalSteps: 2 | 3;
  active: boolean;
  bookAdded: boolean;
  hasBook: boolean;
  hasPodcast: boolean;
  onStep: (step: HomeSetupStep) => void;
  onBookReady: () => void;
  onFinish: () => void;
  onExit?: () => void;
};

export function HomeSetupGuide({
  step,
  totalSteps,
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
  const bookStep = step === "book";
  const uploadedBook = snapshot.items.some(
    (item) => item.contentKind === "reading" && item.phase === "ready",
  );
  const bookConfirmed = bookAdded || hasBook || uploadedBook;

  useEffect(() => {
    if (!active) return;
    if (uploadedBook && !snapshot.isActive && snapshot.failedCount === 0) {
      // Keep the completion card mounted until the book step has been replaced.
      if (bookAdded) {
        clearSettled();
        return;
      }
      if (!bookStep) {
        onBookReady();
        return;
      }
      const timer = setTimeout(onBookReady, BOOK_READY_DELAY_MS);
      return () => clearTimeout(timer);
    }
    // Replay always opens the book step, even if the shelf updates on entry.
    if (bookStep && hasBook && snapshot.totalCount === 0 && !onExit)
      onBookReady();
  }, [
    active,
    bookAdded,
    bookStep,
    clearSettled,
    hasBook,
    onBookReady,
    onExit,
    snapshot,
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
  const nextStep = () => {
    if (bookConfirmed) onBookReady();
    else onStep("podcasts");
  };
  const goBack = () => {
    Keyboard.dismiss();
    onStep("book");
  };
  const showBack = !bookStep && !bookConfirmed;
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
  const current = bookStep ? 1 : 2;

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={style.screen}
      testID="mobile-home-setup"
    >
      <View
        style={[
          style.viewport,
          {
            paddingTop: 8,
            paddingBottom: keyboardVisible ? 6 : insets.bottom + 8,
            paddingHorizontal: 18,
          },
        ]}
      >
        <View style={[style.column, style.toolbar]}>
          {bookStep && onExit ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("common:actions.back")}
              onPress={onExit}
              style={style.back}
            >
              <BackArrowIcon size={20} color={colors.text.primary} />
            </TouchableOpacity>
          ) : null}
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: totalSteps, now: current }}
            style={style.progress}
          >
            <View style={[style.segment, style.reachedSegment]} />
            <View style={[style.segment, !bookStep && style.reachedSegment]} />
            {totalSteps === 3 && <View style={style.segment} />}
            <Text style={style.count}>
              {`${formatter.formatNumber(current)} / ${formatter.formatNumber(totalSteps)}`}
            </Text>
          </View>
        </View>
        <View style={[style.column, style.step]}>
          {bookStep ? (
            <ScrollView contentContainerStyle={style.bookContent}>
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
                onPress={nextStep}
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
            </ScrollView>
          ) : (
            <View style={[style.card, style.podcastCard]}>
              <View style={style.heading}>
                {showBack ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={t("common:actions.back")}
                    testID="mobile-home-setup-back-to-book"
                    onPress={goBack}
                    style={style.back}
                  >
                    <BackArrowIcon size={20} color={colors.text.primary} />
                  </TouchableOpacity>
                ) : null}
                <Text
                  accessibilityRole="header"
                  style={style.title}
                  testID="mobile-home-setup-podcasts-heading"
                >
                  {t("navigation:dashboard.setup.findPodcasts")}
                </Text>
              </View>
              <HomeSetupPodcasts
                active={active}
                keyboardVisible={keyboardVisible}
                canFinish={bookConfirmed || hasPodcast}
                uploadFeedback={
                  snapshot.isActive || snapshot.failedCount > 0
                    ? uploadFeedback
                    : null
                }
                onFinish={onFinish}
              />
            </View>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
