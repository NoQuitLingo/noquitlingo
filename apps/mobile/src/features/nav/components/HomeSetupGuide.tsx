import { type ReactNode, useEffect, useMemo } from "react";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "@lumoralingo/i18n/react";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";
import { useMobileContentUploads } from "../../content-upload/MobileContentUploadProvider";
import { getFloatingTabBarInset } from "../../../navigation/tabBarStyle";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import type { HomeSetupStep } from "../useHomeSetup";
import { HomeSetupPodcasts } from "./HomeSetupPodcasts";

const styles = createThemedStyles(({ colors }) => ({
  screen: { flex: 1, paddingHorizontal: 20, paddingTop: 28 },
  step: { flex: 1, marginTop: 18 },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headingCopy: { flex: 1, gap: 8 },
  title: {
    color: colors.text.primary,
    fontSize: 22,
    fontWeight: "700",
  },
  progress: { flexDirection: "row", gap: 4 },
  segment: {
    width: 22,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.border.default,
  },
  currentSegment: { backgroundColor: colors.text.primary },
  guidance: {
    color: colors.text.secondary,
    fontSize: 15,
    lineHeight: 22,
    marginTop: 10,
  },
  choose: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginTop: 20,
    backgroundColor: colors.action.primaryBg,
  },
  chooseLabel: {
    color: colors.action.primaryFg,
    fontSize: 15,
    fontWeight: "600",
  },
  next: {
    minHeight: 48,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 8,
  },
  nextLabel: {
    color: colors.text.secondary,
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
}));

type Props = {
  step: HomeSetupStep;
  header: ReactNode;
  active: boolean;
  bookAdded: boolean;
  hasContent: boolean;
  onStep: (step: HomeSetupStep) => void;
  onBookReady: () => void;
  onFinish: () => void;
};

export function HomeSetupGuide({
  step,
  header,
  active,
  bookAdded,
  hasContent,
  onStep,
  onBookReady,
  onFinish,
}: Props) {
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const style = useThemedStyles(styles);
  const { bottom } = useSafeAreaInsets();
  const { chooseFiles, snapshot } = useMobileContentUploads();
  const bookReady = snapshot.items.some(
    (item) => item.contentKind === "reading" && item.phase === "ready",
  );
  useEffect(() => {
    if (!bookAdded && bookReady) onBookReady();
  }, [bookAdded, bookReady, onBookReady]);
  const bottomInset = getFloatingTabBarInset(bottom) + 16;
  const entering = useMemo(
    () => FadeIn.duration(160).reduceMotion(ReduceMotion.System),
    [],
  );
  const bookStep = step === "book";
  const renderHeading = (actions?: ReactNode) => (
    <View style={style.heading}>
      <View style={style.headingCopy}>
        <Text
          accessibilityRole="header"
          style={style.title}
          testID={`mobile-home-setup-${step}-heading`}
        >
          {t(
            bookStep
              ? "navigation:dashboard.setup.addBook"
              : "navigation:dashboard.setup.findPodcasts",
          )}
        </Text>
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 2, now: bookStep ? 1 : 2 }}
          style={style.progress}
        >
          <View style={[style.segment, bookStep && style.currentSegment]} />
          <View style={[style.segment, !bookStep && style.currentSegment]} />
        </View>
      </View>
      {actions}
    </View>
  );

  return (
    <View
      style={[style.screen, surfaces.pageBackground]}
      testID="mobile-home-setup"
    >
      {header}
      <Animated.View key={step} entering={entering} style={style.step}>
        {bookStep ? (
          <>
            {renderHeading()}
            <ScrollView contentContainerStyle={{ paddingBottom: bottomInset }}>
              <Text style={style.guidance}>
                {t("sources:uploads.drop.supportedA11y")}
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                style={style.choose}
                testID="mobile-home-setup-choose-book"
                onPress={() => void chooseFiles("reading")}
              >
                <Text style={style.chooseLabel}>
                  {t("navigation:dashboard.setup.chooseBookFile")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                style={style.next}
                testID="mobile-home-setup-find-podcasts"
                onPress={() => onStep("podcasts")}
              >
                <Text style={style.nextLabel}>
                  {t("navigation:dashboard.setup.findPodcasts")}
                </Text>
                <ForwardArrowIcon size={16} color={colors.text.secondary} />
              </TouchableOpacity>
            </ScrollView>
          </>
        ) : (
          <HomeSetupPodcasts
            active={active}
            bottomInset={bottomInset}
            hasUploadFeedback={snapshot.totalCount > 0}
            canFinish={bookAdded || hasContent}
            renderHeading={renderHeading}
            onBack={bookAdded ? undefined : () => onStep("book")}
            onFinish={onFinish}
          />
        )}
      </Animated.View>
    </View>
  );
}
