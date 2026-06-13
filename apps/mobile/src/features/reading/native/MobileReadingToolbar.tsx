import { memo } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import {
  ChevronLeft,
  GraduationCap,
  Highlighter,
  List,
  Zap,
} from "lucide-react-native";
import CollocationLevelSwitch, {
  type CollocationDisplayLevel,
} from "../../../components/content/CollocationLevelSwitch";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import type { MobileReaderChromeState } from "./readerMode";

type MobileReadingToolbarProps = {
  collocationDisplayLevel: CollocationDisplayLevel;
  effectiveMarkerModeEnabled: boolean;
  isContentReviewMode: boolean;
  readerChromeState: MobileReaderChromeState;
  readingSentenceStudySourceId: string | null | undefined;
  showHighlights: boolean;
  tocItemsCount: number;
  tocNavigableCount: number;
  visibleHighlightCount: number;
  onBack: () => void;
  onOpenSentenceStudy: () => void;
  onOpenToc: () => void;
  onToggleHighlights: () => void;
  onToggleMarkerMode: () => void;
  onSetCollocationDisplayLevel: (level: CollocationDisplayLevel) => void;
};

export const MobileReadingToolbar = memo(function MobileReadingToolbar({
  collocationDisplayLevel,
  effectiveMarkerModeEnabled,
  isContentReviewMode,
  readerChromeState,
  readingSentenceStudySourceId,
  showHighlights,
  tocItemsCount,
  tocNavigableCount,
  visibleHighlightCount,
  onBack,
  onOpenSentenceStudy,
  onOpenToc,
  onToggleHighlights,
  onToggleMarkerMode,
  onSetCollocationDisplayLevel,
}: MobileReadingToolbarProps) {
  return (
    <>
      <View
        className="min-h-14 flex-row items-center justify-between px-3 border-b border-border-default bg-surface-canvas z-10"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          onPress={onBack}
          className="-ml-1 flex-row items-center rounded-lg border border-border-default bg-surface-card px-2 py-1.5"
          style={nativeWindFallbacks.borderDefault}
        >
          <ChevronLeft color={colorTokens.text.secondary} size={16} />
          <Text className="text-text-secondary font-bold uppercase tracking-wider text-[10px]">
            Back
          </Text>
        </TouchableOpacity>

        <View className="mx-2 flex-1 flex-row items-center justify-center">
          {isContentReviewMode ? (
            <View className="min-w-0 flex-1 items-center px-2">
              <Text
                className="text-text-muted font-bold uppercase tracking-wider text-[10px]"
                numberOfLines={1}
              >
                Article Review
              </Text>
            </View>
          ) : readerChromeState.showTextLearningControls ? (
            <View
              className="flex-row items-center rounded-xl border border-border-default bg-surface-card p-1"
              style={nativeWindFallbacks.borderDefault}
            >
              <View className="max-w-[92px] px-2">
                <Text
                  className="text-text-muted font-mono uppercase tracking-wider text-[9px]"
                  numberOfLines={1}
                >
                  Wordbook
                </Text>
                <Text className="text-action-primary-bg font-bold text-[10px]">
                  {visibleHighlightCount} matches
                </Text>
              </View>

              <View className="h-4 w-px bg-border-default" />

              <TouchableOpacity
                className="rounded-lg p-1.5"
                style={
                  showHighlights
                    ? {
                        backgroundColor: rgbaToken(
                          colorTokens.status.warningRgb,
                          0.14,
                        ),
                      }
                    : undefined
                }
                onPress={onToggleHighlights}
              >
                <Zap
                  color={
                    showHighlights
                      ? colorTokens.status.warning
                      : colorTokens.text.muted
                  }
                  size={15}
                />
              </TouchableOpacity>

              <TouchableOpacity
                className="rounded-lg p-1.5"
                style={
                  effectiveMarkerModeEnabled
                    ? {
                        backgroundColor: rgbaToken(
                          colorTokens.status.warningRgb,
                          0.12,
                        ),
                      }
                    : undefined
                }
                disabled={isContentReviewMode}
                onPress={onToggleMarkerMode}
              >
                <Highlighter
                  color={
                    effectiveMarkerModeEnabled
                      ? colorTokens.status.warning
                      : isContentReviewMode
                        ? colorTokens.action.secondaryBg
                        : colorTokens.text.muted
                  }
                  size={15}
                />
              </TouchableOpacity>
            </View>
          ) : (
            <View
              className="rounded-xl border border-border-default bg-surface-card px-3 py-2"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted font-bold uppercase tracking-wider text-[10px]">
                Image pages
              </Text>
            </View>
          )}
        </View>

        <View className="flex-row items-center gap-2">
          {!isContentReviewMode && tocItemsCount > 0 ? (
            <TouchableOpacity
              className="flex-row items-center rounded-lg border border-border-default bg-surface-card px-2 py-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={onOpenToc}
            >
              <List color={colorTokens.text.secondary} size={15} />
              <Text className="ml-1 text-text-secondary font-bold uppercase tracking-wider text-[10px]">
                {tocNavigableCount || "TOC"}
              </Text>
            </TouchableOpacity>
          ) : null}

          {!isContentReviewMode &&
          readerChromeState.showTextLearningControls &&
          readingSentenceStudySourceId ? (
            <TouchableOpacity
              className="flex-row items-center rounded-lg bg-action-primary-bg px-2.5 py-2"
              onPress={onOpenSentenceStudy}
            >
              <GraduationCap color={colorTokens.text.inverse} size={15} />
              <Text className="ml-1 text-text-inverse font-bold uppercase tracking-wider text-[10px]">
                Study
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {!isContentReviewMode && readerChromeState.showCollocationControls ? (
        <View
          className="min-h-12 flex-row items-center justify-end gap-2 border-b border-border-default bg-surface-canvas px-3 py-2"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <View className="flex-row items-center gap-2">
            <Text className="text-text-muted font-mono uppercase tracking-wider text-[10px]">
              Collocations
            </Text>
            <CollocationLevelSwitch
              value={collocationDisplayLevel}
              onChange={onSetCollocationDisplayLevel}
            />
          </View>
        </View>
      ) : null}
    </>
  );
});
