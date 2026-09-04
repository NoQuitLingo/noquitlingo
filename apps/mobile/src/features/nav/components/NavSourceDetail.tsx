import { useI18n } from "@lumoralingo/i18n/react";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { CoverCard } from "../../../components/nav/NavCards";
import { FLOATING_TAB_BAR_HEIGHT } from "../../../navigation/tabBarStyle";
import { rgbaToken } from "../../../styles/tokens";
import type { LearningMode, SourceCard } from "../navTypes";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";

interface NavSourceDetailProps {
  collectionTitle: string;
  epubDetailLoading: boolean;
  imageAuthToken?: string | null;
  onOpenMode: (mode: LearningMode) => void;
  resolveCoverUri: (uri?: string) => string | undefined;
  source: SourceCard;
  sourceModes: LearningMode[];
}

interface NavSourceResumeDockProps {
  onOpenMode: (mode: LearningMode) => void;
  resumeMode: LearningMode;
}

const RESUME_DOCK_AUTO_COLLAPSE_MS = 1600;
const RESUME_DOCK_BOTTOM_OFFSET = FLOATING_TAB_BAR_HEIGHT + 16;
const RESUME_DOCK_EXPANDED_WIDTH = 260;

export function NavSourceResumeDock({
  onOpenMode,
  resumeMode,
}: NavSourceResumeDockProps) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [collapsed, setCollapsed] = useState(false);
  const collapseProgress = useRef(new Animated.Value(0)).current;
  const { width: viewportWidth } = useWindowDimensions();
  const ResumeIcon = resumeMode.icon;
  const expandedWidth = Math.min(
    RESUME_DOCK_EXPANDED_WIDTH,
    Math.max(48, viewportWidth - 40),
  );
  const dockWidth = collapseProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [expandedWidth, 48],
  });
  const copyOpacity = collapseProgress.interpolate({
    inputRange: [0, 0.45, 1],
    outputRange: [1, 0, 0],
  });
  const copyTranslateX = collapseProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 8],
  });

  useEffect(() => {
    const collapseTimer = setTimeout(() => {
      setCollapsed(true);
      Animated.timing(collapseProgress, {
        duration: 280,
        easing: Easing.out(Easing.cubic),
        toValue: 1,
        useNativeDriver: false,
      }).start();
    }, RESUME_DOCK_AUTO_COLLAPSE_MS);

    return () => {
      clearTimeout(collapseTimer);
      collapseProgress.stopAnimation();
    };
  }, [collapseProgress]);

  return (
    <Animated.View
      style={[themedStyles.resumeDockMotion, { width: dockWidth }]}
      testID="nav-source-resume-dock-motion"
    >
      <Pressable
        accessibilityHint={resumeMode.description}
        accessibilityLabel={resumeMode.title}
        accessibilityRole="button"
        onPress={() => onOpenMode(resumeMode)}
        style={themedStyles.resumeDock}
        testID={
          collapsed
            ? "nav-source-resume-dock-collapsed"
            : "nav-source-resume-dock"
        }
      >
        <View style={themedStyles.resumeDockIcon}>
          <ResumeIcon color={colors.text.inverse} size={17} />
        </View>
        <Animated.View
          style={[
            themedStyles.resumeDockCopy,
            {
              opacity: copyOpacity,
              transform: [{ translateX: copyTranslateX }],
            },
          ]}
        >
          <Text numberOfLines={1} style={themedStyles.resumeDockEyebrow}>
            {t("navigation:dashboard.source.continueSession")}
          </Text>
          <Text numberOfLines={1} style={themedStyles.resumeDockTitle}>
            {resumeMode.title}
          </Text>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

export function NavSourceDetail({
  collectionTitle,
  epubDetailLoading,
  imageAuthToken,
  onOpenMode,
  resolveCoverUri,
  source,
  sourceModes,
}: NavSourceDetailProps) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const problemTitle =
    source.problemTitle ||
    (source.sourceType === "comic"
      ? t("navigation:dashboard.errors.unreadableArchive")
      : t("navigation:dashboard.errors.sourceUnavailable"));
  const problemText =
    source.problemText ||
    (source.sourceType === "comic"
      ? t("navigation:dashboard.errors.unreadableArchiveMessage")
      : t("navigation:dashboard.errors.sourceUnavailableMessage"));
  const studyModes = sourceModes.filter((mode) => mode.id !== "resume-last");
  const modePickerDescription =
    source.sourceType === "epub"
      ? t("navigation:dashboard.source.chooseBookMode")
      : t("navigation:dashboard.source.chooseSourceMode");
  const normalizedStat = source.stat.trim();
  const compactMetadata = [
    source.subtitle,
    source.sourceType,
    epubDetailLoading || normalizedStat.toLowerCase() === "ready"
      ? null
      : normalizedStat,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <View style={themedStyles.hero} testID="nav-source-detail-hero">
        <Text style={themedStyles.heroCollection}>{collectionTitle}</Text>

        <View
          style={themedStyles.heroStack}
          testID="nav-source-detail-hero-stack"
        >
          <View
            style={themedStyles.coverFrame}
            testID="nav-source-detail-cover"
          >
            <CoverCard
              coverGlyph={source.coverGlyph}
              coverImage={resolveCoverUri(source.coverImage)}
              imageAuthToken={imageAuthToken}
              problemLabel={
                source.isProblem
                  ? t("navigation:dashboard.source.failed")
                  : undefined
              }
              recyclingKey={source.id}
              showBorder={false}
              subtitle={source.subtitle}
              title={source.title}
              toneIndex={source.toneIndex}
              typeLabel={
                source.sourceType === "epub"
                  ? "EPUB"
                  : source.sourceType.toUpperCase()
              }
            />
          </View>

          <View style={themedStyles.heroCopy} testID="nav-source-detail-copy">
            <Text
              numberOfLines={4}
              style={themedStyles.heroTitle}
              testID="nav-source-detail-title"
            >
              {source.title}
            </Text>
            <Text
              numberOfLines={1}
              style={themedStyles.heroMetadata}
              testID="nav-source-detail-metadata"
            >
              {compactMetadata}
            </Text>
          </View>
        </View>

        {source.sourceType !== "epub" ? (
          <Text numberOfLines={1} style={themedStyles.heroSummary}>
            {source.summary}
          </Text>
        ) : null}
      </View>

      {source.isProblem ? (
        <View style={themedStyles.problemCard}>
          <Text className="text-sm font-bold text-text-primary">
            {problemTitle}
          </Text>
          <Text className="mt-1 text-xs leading-5 text-text-muted">
            {problemText}
          </Text>
        </View>
      ) : (
        <View style={themedStyles.modeSection} testID="nav-source-mode-picker">
          <View style={themedStyles.modeHeader}>
            <View style={themedStyles.modeTitleRow}>
              <Text className="font-serif text-xl font-bold text-text-primary">
                {t("navigation:dashboard.source.studyModes")}
              </Text>
              <Text className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                {t("navigation:dashboard.modeCount", {
                  count: studyModes.length,
                  formattedCount: formatter.formatNumber(studyModes.length),
                })}
              </Text>
            </View>
            <Text className="mt-1 text-xs text-text-muted">
              {modePickerDescription}
            </Text>
          </View>

          <View style={themedStyles.primaryModeGrid}>
            {studyModes.map((mode, index) => {
              const ModeIcon = mode.icon;
              return (
                <TouchableOpacity
                  accessibilityHint={mode.description}
                  accessibilityLabel={mode.title}
                  accessibilityRole="button"
                  activeOpacity={0.74}
                  key={mode.id}
                  onPress={() => onOpenMode(mode)}
                  style={[
                    themedStyles.primaryModeTile,
                    index > 0 ? themedStyles.primaryModeTileDivider : null,
                  ]}
                  testID={`nav-source-mode-${mode.id}`}
                >
                  <View style={themedStyles.primaryModeTopRow}>
                    <ModeIcon color={colors.action.primaryBg} size={22} />
                    <ForwardArrowIcon color={colors.text.muted} size={16} />
                  </View>
                  <Text
                    className="mt-4 font-serif text-base font-bold leading-5 text-text-primary"
                    numberOfLines={2}
                  >
                    {mode.title}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {source.sourceType === "epub" && epubDetailLoading ? (
            <View style={themedStyles.loadingRow}>
              <ActivityIndicator color={colors.text.primary} size="small" />
              <Text className="ml-2 text-xs text-text-muted">
                {t("navigation:dashboard.source.loadingChapterStatus")}
              </Text>
            </View>
          ) : null}
        </View>
      )}
    </>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  coverFrame: {
    borderCurve: "continuous",
    borderRadius: 12,
    overflow: "hidden",
    width: 176,
  },
  hero: {
    alignItems: "stretch",
  },
  heroCollection: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.5,
    textAlign: "center",
    textTransform: "uppercase",
  },
  heroCopy: {
    alignItems: "center",
    marginTop: 14,
    width: "100%",
  },
  heroMetadata: {
    color: colors.text.muted,
    fontSize: 11,
    fontWeight: "700",
    lineHeight: 16,
    marginTop: 8,
    textAlign: "center",
  },
  heroStack: {
    alignItems: "center",
    marginTop: 14,
  },
  heroSummary: {
    color: colors.text.muted,
    fontSize: 14,
    lineHeight: 22,
    marginTop: 16,
    textAlign: "center",
  },
  heroTitle: {
    color: colors.text.primary,
    fontFamily: "serif",
    fontSize: 22,
    fontWeight: "800",
    lineHeight: 28,
    textAlign: "center",
  },
  loadingRow: {
    alignItems: "center",
    flexDirection: "row",
    marginTop: 16,
  },
  modeHeader: {
    borderBottomColor: colors.border.strong,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 14,
  },
  modeSection: {
    borderBottomColor: colors.border.strong,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginTop: 24,
  },
  modeTitleRow: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  primaryModeGrid: {
    alignSelf: "stretch",
    flexDirection: "row",
    width: "100%",
  },
  primaryModeTile: {
    flex: 1,
    minHeight: 112,
    minWidth: 0,
    paddingHorizontal: 14,
    paddingVertical: 16,
  },
  primaryModeTileDivider: {
    borderLeftColor: colors.border.default,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  primaryModeTopRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  problemCard: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 16,
    padding: 16,
  },
  resumeDock: {
    alignItems: "center",
    backgroundColor: colors.surface.inverse,
    borderColor: colors.border.strong,
    borderCurve: "continuous",
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flex: 1,
    flexDirection: "row",
    overflow: "hidden",
    paddingHorizontal: 6,
    width: "100%",
  },
  resumeDockMotion: {
    bottom: RESUME_DOCK_BOTTOM_OFFSET,
    elevation: 12,
    height: 48,
    position: "absolute",
    end: 20,
    shadowColor: colors.surface.inverse,
    shadowOffset: { height: 6, width: 0 },
    shadowOpacity: 0.22,
    shadowRadius: 12,
    zIndex: 30,
  },
  resumeDockCopy: {
    flex: 1,
    marginStart: 12,
    minWidth: 0,
  },
  resumeDockEyebrow: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.65),
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  resumeDockIcon: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 999,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  resumeDockTitle: {
    color: colors.text.inverse,
    fontSize: 14,
    fontWeight: "800",
    marginTop: 2,
  },
}));
