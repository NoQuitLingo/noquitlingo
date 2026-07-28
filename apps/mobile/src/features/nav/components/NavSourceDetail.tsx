import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import { ArrowRight } from "lucide-react-native";

import { CoverCard, SectionHeader } from "../../../components/nav/NavCards";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens } from "../../../styles/tokens";
import type { LearningMode, SourceCard } from "../navTypes";

interface NavSourceDetailProps {
  collectionTitle: string;
  epubDetailLoading: boolean;
  imageAuthToken?: string | null;
  onOpenMode: (mode: LearningMode) => void;
  resolveCoverUri: (uri?: string) => string | undefined;
  source: SourceCard;
  sourceModes: LearningMode[];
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
  const problemTitle =
    source.problemTitle ||
    (source.sourceType === "comic"
      ? "Unreadable archive"
      : "Source unavailable");
  const problemText =
    source.problemText ||
    (source.sourceType === "comic"
      ? "LumoraLingo found this comic, but it does not contain readable image pages."
      : "This source cannot be opened right now.");
  const modePickerDescription =
    source.sourceType === "epub"
      ? "Choose how you want to continue this book."
      : "Choose how you want to continue this source.";

  return (
    <>
      <View
        className="overflow-hidden rounded-3xl border border-border-default bg-surface-card p-4 shadow-sm"
        style={nativeWindFallbacks.borderDefault}
        testID="nav-source-detail-hero"
      >
        <View className="flex-row items-start">
          <View className="w-[104px] shrink-0">
            <CoverCard
              title={source.title}
              subtitle={source.subtitle}
              coverGlyph={source.coverGlyph}
              coverImage={resolveCoverUri(source.coverImage)}
              imageAuthToken={imageAuthToken}
              toneIndex={source.toneIndex}
              typeLabel={
                source.sourceType === "epub"
                  ? "EPUB"
                  : source.sourceType.toUpperCase()
              }
              problemLabel={source.isProblem ? "FAILED" : undefined}
              recyclingKey={source.id}
              showBorder={false}
            />
          </View>

          <View className="ml-4 min-w-0 flex-1 pt-0.5">
            <View
              className="self-start rounded-full border border-border-default bg-surface-raised px-2.5 py-1"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted text-[10px] font-bold uppercase tracking-wider">
                {collectionTitle}
              </Text>
            </View>
            <Text
              className="mt-3 text-[24px] font-bold leading-7 tracking-tight text-text-primary"
              numberOfLines={3}
            >
              {source.title}
            </Text>
            <Text
              className="mt-1 text-xs font-medium text-text-secondary"
              numberOfLines={2}
            >
              {source.subtitle}
            </Text>
          </View>
        </View>

        <Text
          className="mt-4 text-sm leading-6 text-text-muted"
          numberOfLines={4}
        >
          {source.summary}
        </Text>
      </View>

      {source.isProblem ? (
        <View
          className="mt-4 rounded-2xl border border-border-default bg-surface-card p-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm font-bold text-text-primary">
            {problemTitle}
          </Text>
          <Text className="mt-1 text-xs leading-5 text-text-muted">
            {problemText}
          </Text>
        </View>
      ) : (
        <View testID="nav-source-mode-picker">
          <SectionHeader
            title="Study Modes"
            subtitle={modePickerDescription}
            rightLabel={`${sourceModes.length} ${
              sourceModes.length === 1 ? "mode" : "modes"
            }`}
          />

          <View className="gap-3">
            {sourceModes.map((mode) => {
              const Icon = mode.icon;
              return (
                <TouchableOpacity
                  accessibilityHint={mode.description}
                  accessibilityLabel={mode.title}
                  accessibilityRole="button"
                  activeOpacity={0.78}
                  className="min-h-[88px] flex-row items-center rounded-2xl border border-border-default bg-surface-card px-4 py-3.5"
                  key={mode.id}
                  onPress={() => onOpenMode(mode)}
                  style={nativeWindFallbacks.borderDefault}
                  testID={`nav-source-mode-${mode.id}`}
                >
                  <View className="h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-action-primary-bg/10">
                    <Icon size={19} color={colorTokens.action.primaryBg} />
                  </View>
                  <View className="ml-3 min-w-0 flex-1">
                    <Text className="text-sm font-bold text-text-primary">
                      {mode.title}
                    </Text>
                    <Text
                      className="mt-1 text-xs leading-5 text-text-muted"
                      numberOfLines={2}
                    >
                      {mode.description}
                    </Text>
                  </View>
                  <ArrowRight
                    color={colorTokens.text.muted}
                    size={17}
                    style={{ marginLeft: 8 }}
                  />
                </TouchableOpacity>
              );
            })}
          </View>

          {source.sourceType === "epub" && epubDetailLoading ? (
            <View className="mt-4 flex-row items-center self-start">
              <ActivityIndicator
                color={colorTokens.text.primary}
                size="small"
              />
              <Text className="ml-2 text-xs text-text-muted">
                Loading chapter status...
              </Text>
            </View>
          ) : null}
        </View>
      )}
    </>
  );
}
