import { useI18n } from "@lumoralingo/i18n/react";
import { memo } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import {
  GraduationCap,
  Highlighter,
  Languages,
  List,
  Zap,
} from "lucide-react-native";
import { rgbaToken } from "../../../styles/tokens";
import type { MobileReaderChromeState } from "./readerMode";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { BackChevronIcon } from "../../../components/ui/DirectionalIcons";

type MobileReadingToolbarProps = {
  effectiveMarkerModeEnabled: boolean;
  isContentReviewMode: boolean;
  reviewTitle?: string;
  readerChromeState: MobileReaderChromeState;
  readingSentenceStudySourceId: string | null | undefined;
  showHighlights: boolean;
  tocItemsCount: number;
  tocNavigableCount: number;
  onBack: () => void;
  onOpenSentenceStudy: () => void;
  onOpenToc: () => void;
  onToggleHighlights: () => void;
  onToggleMarkerMode: () => void;
  wordWiseEnabled?: boolean;
  onToggleWordWise?: () => void;
};

export const MobileReadingToolbar = memo(function MobileReadingToolbar({
  effectiveMarkerModeEnabled,
  isContentReviewMode,
  reviewTitle,
  readerChromeState,
  readingSentenceStudySourceId,
  showHighlights,
  tocItemsCount,
  tocNavigableCount,
  onBack,
  onOpenSentenceStudy,
  onOpenToc,
  onToggleHighlights,
  onToggleMarkerMode,
  wordWiseEnabled = false,
  onToggleWordWise,
}: MobileReadingToolbarProps) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  return (
    <>
      <View
        className="min-h-14 flex-row items-center justify-between px-3 border-b border-border-default bg-surface-canvas z-10"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          onPress={onBack}
          className="-ms-1 flex-row items-center rounded-lg border border-border-default bg-surface-card px-2 py-1.5"
          style={nativeWindFallbacks.borderDefault}
          accessibilityRole="button"
          accessibilityLabel={t("reading:actions.back")}
        >
          <BackChevronIcon color={colors.text.secondary} size={16} />
          <Text className="text-text-secondary font-bold uppercase tracking-wider text-[10px]">
            {t("reading:actions.back")}
          </Text>
        </TouchableOpacity>

        <View className="mx-2 flex-1 flex-row items-center justify-center">
          {isContentReviewMode ? (
            <View className="min-w-0 flex-1 items-center px-2">
              <Text
                className="text-text-muted font-bold uppercase tracking-wider text-[10px]"
                numberOfLines={1}
              >
                {reviewTitle ?? t("reading:articleReview")}
              </Text>
            </View>
          ) : readerChromeState.showTextLearningControls ? null : (
            <View
              className="rounded-xl border border-border-default bg-surface-card px-3 py-2"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted font-bold uppercase tracking-wider text-[10px]">
                {t("reading:imagePages")}
              </Text>
            </View>
          )}
        </View>

        <View
          accessibilityLabel={t("reading:actions.readerActions")}
          className="ms-auto flex-row items-center gap-1"
          testID="mobile-reader-actions"
        >
          {!isContentReviewMode &&
          readerChromeState.showTextLearningControls ? (
            <View
              className="flex-row items-center rounded-xl border border-border-default bg-surface-card p-1"
              style={nativeWindFallbacks.borderDefault}
            >
              <TouchableOpacity
                accessibilityLabel={t(
                  "reading:actions.toggleWordbookHighlights",
                )}
                accessibilityRole="button"
                accessibilityState={{ checked: showHighlights }}
                className="rounded-lg p-1.5"
                style={
                  showHighlights
                    ? {
                        backgroundColor: rgbaToken(
                          colors.status.warningRgb,
                          0.14,
                        ),
                      }
                    : undefined
                }
                onPress={onToggleHighlights}
              >
                <Zap
                  color={
                    showHighlights ? colors.status.warning : colors.text.muted
                  }
                  size={15}
                />
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityLabel={
                  effectiveMarkerModeEnabled
                    ? t("reading:actions.markerModeOn")
                    : t("reading:actions.markerModeOff")
                }
                accessibilityRole="button"
                accessibilityState={{ selected: effectiveMarkerModeEnabled }}
                className="rounded-lg p-1.5"
                style={
                  effectiveMarkerModeEnabled
                    ? {
                        backgroundColor: rgbaToken(
                          colors.status.warningRgb,
                          0.12,
                        ),
                      }
                    : undefined
                }
                onPress={onToggleMarkerMode}
              >
                <Highlighter
                  color={
                    effectiveMarkerModeEnabled
                      ? colors.status.warning
                      : colors.text.muted
                  }
                  size={15}
                />
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityLabel={t("reading:wordWise.toggle")}
                accessibilityRole="button"
                accessibilityState={{ selected: wordWiseEnabled }}
                className="rounded-lg p-1.5"
                style={
                  wordWiseEnabled
                    ? {
                        backgroundColor: rgbaToken(
                          colors.status.warningRgb,
                          0.12,
                        ),
                      }
                    : undefined
                }
                onPress={onToggleWordWise}
              >
                <Languages
                  color={
                    wordWiseEnabled ? colors.status.warning : colors.text.muted
                  }
                  size={15}
                />
              </TouchableOpacity>
            </View>
          ) : null}

          {!isContentReviewMode && tocItemsCount > 0 ? (
            <TouchableOpacity
              className="flex-row items-center rounded-lg border border-border-default bg-surface-card px-2 py-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={onOpenToc}
              accessibilityRole="button"
              accessibilityLabel={t("reading:actions.tableOfContents")}
            >
              <List color={colors.text.secondary} size={15} />
              <Text className="ml-1 text-text-secondary font-bold uppercase tracking-wider text-[10px]">
                {tocNavigableCount
                  ? formatter.formatNumber(tocNavigableCount)
                  : t("reading:toc.abbreviation")}
              </Text>
            </TouchableOpacity>
          ) : null}

          {!isContentReviewMode &&
          readerChromeState.showTextLearningControls &&
          readingSentenceStudySourceId ? (
            <TouchableOpacity
              className="flex-row items-center rounded-lg bg-action-primary-bg px-2.5 py-2"
              onPress={onOpenSentenceStudy}
              accessibilityRole="button"
              accessibilityLabel={t("reading:actions.studyArticle")}
            >
              <GraduationCap color={colors.text.inverse} size={15} />
              <Text className="ml-1 text-text-inverse font-bold uppercase tracking-wider text-[10px]">
                {t("reading:actions.study")}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    </>
  );
});
