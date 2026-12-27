import { useI18n } from "@noquitlingo/i18n/react";
import { memo } from "react";
import { StyleSheet, TouchableOpacity, View } from "react-native";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import { Highlighter, Languages, List, Zap } from "lucide-react-native";
import { rgbaToken } from "../../../styles/tokens";
import type { MobileReaderChromeState } from "./readerMode";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import {
  COMPACT_HEADER_BUTTON_HEIGHT,
  COMPACT_HEADER_BUTTON_SIDE_INSET,
  CompactHeaderButton,
} from "../../../components/ui/CompactHeaderButton";
import { BackChevronIcon } from "../../../components/ui/DirectionalIcons";
import { ReadingMoreMenu } from "./ReadingMoreMenu";
import {
  ReadingToolbarSpotlight,
  type ReadingToolbarTarget,
} from "./ReadingToolbarSpotlight";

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
  onOpenGuide?: () => void;
  guideTarget?: ReadingToolbarTarget | null;
  onDismissMore?: () => void;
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
  onOpenGuide,
  guideTarget,
  onDismissMore,
  onToggleHighlights,
  onToggleMarkerMode,
  wordWiseEnabled = false,
  onToggleWordWise,
}: MobileReadingToolbarProps) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const spotlight = (target?: ReadingToolbarTarget) =>
    guideTarget === undefined ? undefined : guideTarget === target;
  return (
    <>
      <View
        className="min-h-14 flex-row items-center justify-between px-3 border-b border-border-default bg-surface-canvas z-10"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <ReadingToolbarSpotlight focused={spotlight()}>
          <CompactHeaderButton
            accessibilityLabel={t("reading:actions.back")}
            onPress={onBack}
            outlined={!isContentReviewMode}
            variant="icon"
          >
            <BackChevronIcon color={colors.text.secondary} size={21} />
          </CompactHeaderButton>
        </ReadingToolbarSpotlight>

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
          className="ms-auto flex-row items-center"
          testID="mobile-reader-actions"
        >
          {!isContentReviewMode &&
          readerChromeState.showTextLearningControls ? (
            <View
              className="flex-row items-center rounded-xl border border-border-default px-1"
              style={[styles.shortcutGroup, nativeWindFallbacks.borderDefault]}
            >
              <ReadingToolbarSpotlight
                focused={spotlight("highlights")}
                alwaysInteractive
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
              </ReadingToolbarSpotlight>

              <ReadingToolbarSpotlight
                focused={spotlight("marker")}
                alwaysInteractive
              >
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
              </ReadingToolbarSpotlight>
              <ReadingToolbarSpotlight
                focused={spotlight("wordWise")}
                alwaysInteractive
                keepActiveAppearance={wordWiseEnabled}
              >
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
                      wordWiseEnabled
                        ? colors.status.warning
                        : colors.text.muted
                    }
                    size={15}
                  />
                </TouchableOpacity>
              </ReadingToolbarSpotlight>
            </View>
          ) : null}

          {!isContentReviewMode && tocItemsCount > 0 ? (
            <ReadingToolbarSpotlight focused={spotlight("contents")}>
              <CompactHeaderButton
                accessibilityLabel={t("reading:actions.tableOfContents")}
                onPress={onOpenToc}
                outlined
              >
                <List color={colors.text.secondary} size={15} />
                <Text
                  className="text-text-secondary font-bold uppercase tracking-wider text-[10px]"
                  maxFontSizeMultiplier={1.8}
                  numberOfLines={1}
                >
                  {tocNavigableCount
                    ? formatter.formatNumber(tocNavigableCount)
                    : t("reading:toc.abbreviation")}
                </Text>
              </CompactHeaderButton>
            </ReadingToolbarSpotlight>
          ) : null}

          {!isContentReviewMode &&
          readerChromeState.showTextLearningControls &&
          (readingSentenceStudySourceId || onOpenGuide) ? (
            <ReadingMoreMenu
              studySourceId={readingSentenceStudySourceId ?? null}
              onOpenSentenceStudy={onOpenSentenceStudy}
              onOpenGuide={onOpenGuide}
              spotlight={spotlight("more")}
              onDismiss={onDismissMore}
            />
          ) : null}
        </View>
      </View>
    </>
  );
});

const styles = StyleSheet.create({
  shortcutGroup: {
    height: COMPACT_HEADER_BUTTON_HEIGHT,
    // Match the side insets of the neighboring outlined button faces.
    marginHorizontal: COMPACT_HEADER_BUTTON_SIDE_INSET,
  },
});
