import type {
  PodcastClipPlanConfirmResponse,
  PodcastClipPlanResponse,
} from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  PODCAST_CLIP_COVERAGE_STEPS,
  usePodcastClipPlan,
  type PodcastClipCoverage,
  type UsePodcastClipPlanResult,
} from "@lumoralingo/shared";
import { Check, Info } from "lucide-react-native";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Pressable,
  Text,
  View,
} from "react-native";

import { rgbaToken } from "../../styles/tokens";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

export function PodcastClipPlanCard({
  episodeId,
  audioDurationSeconds,
  onConfirmed,
  onSaved,
}: {
  episodeId: number;
  audioDurationSeconds?: number;
  onConfirmed?: (
    result: PodcastClipPlanConfirmResponse,
  ) => Promise<void> | void;
  onSaved?: (plan: PodcastClipPlanResponse) => void;
}) {
  const controller = usePodcastClipPlan({
    episodeId,
    audioDurationSeconds,
    onConfirmed,
    onSaved,
  });
  return <PodcastClipPlanCardView controller={controller} />;
}

export function PodcastClipPlanCardView({
  controller,
}: {
  controller: UsePodcastClipPlanResult;
}) {
  const { colors } = useMobileTheme();
  const { formatMessage, formatter, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const { data, actions } = controller;
  const [detailsVisible, setDetailsVisible] = useState(false);
  const errorMessage = data.error
    ? getMobileActionFailureFeedback(data.error, {
        titleDescriptor: describeMessage("podcast:clip.planUnavailableTitle"),
        messageDescriptor: describeMessage(
          "podcast:clip.planUnavailableMessage",
        ),
      }).messageDescriptor
    : null;

  if (errorMessage && !data.plan) {
    return (
      <View
        className="mb-3 rounded-2xl border p-3"
        style={themedStyles.errorSurface}
      >
        <Text className="font-bold text-status-error-fg">
          {t("podcast:clip.planUnavailableTitle")}
        </Text>
        <Text className="mt-1 text-xs leading-5 text-text-secondary">
          {formatMessage(errorMessage)}
        </Text>
      </View>
    );
  }

  if (data.loading || !data.plan || !data.snapshot) {
    return (
      <View
        className="mb-3 flex-row items-center rounded-xl border border-border-subtle p-3"
        style={themedStyles.loadingSurface}
      >
        <ActivityIndicator color={colors.text.muted} />
        <Text className="ml-3 text-sm text-text-muted">
          {t("podcast:clip.findingMoments")}
        </Text>
      </View>
    );
  }

  const count = data.snapshot.clipCount;

  return (
    <View
      className="mb-3 rounded-2xl border border-border-default p-3"
      style={themedStyles.planSurface}
    >
      <View className="flex-row items-center gap-3">
        <Text className="min-w-0 flex-1 font-semibold text-text-primary">
          {t("podcast:clip.createTitle")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("podcast:clip.whySelected")}
          accessibilityState={{ expanded: detailsVisible }}
          className="h-8 w-8 items-center justify-center rounded-full"
          onPress={() => setDetailsVisible((value) => !value)}
        >
          <Info size={17} color={colors.text.muted} />
        </Pressable>
      </View>

      {detailsVisible ? (
        <Text className="mt-2 text-xs leading-5 text-text-secondary">
          {t("podcast:clip.selectionExplanation")}
        </Text>
      ) : null}

      <CoverageSlider
        value={data.coverage}
        disabled={data.saveState === "saving"}
        onChange={actions.setCoverage}
      />

      <View className="mt-4 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Text className="text-sm font-semibold text-text-primary">
          {t("podcast:clip.selectedOfTotal", {
            selected: formatter.formatNumber(count),
            total: formatter.formatNumber(data.plan.candidate_count),
          })}
        </Text>
        <Text className="text-xs font-medium text-text-primary">
          {t("podcast:clip.estimatedMinutes", {
            time: formatter.formatDuration(
              data.snapshot.estimatedMinutes * 60,
              {
                maxUnits: 1,
                unitDisplay: "short",
              },
            ),
          })}
        </Text>
      </View>

      <Pressable
        accessibilityRole="button"
        disabled={data.saveState !== "idle" || count === 0}
        className="mt-3 flex-row items-center justify-center rounded-xl bg-action-primary-bg px-4 py-3"
        style={
          data.saveState !== "idle" || count === 0
            ? themedStyles.disabled
            : undefined
        }
        onPress={() => {
          void actions.save();
        }}
      >
        {data.saveState === "saving" ? (
          <ActivityIndicator color={colors.text.inverse} />
        ) : data.saveState === "saved" ? (
          <Check size={17} color={colors.text.inverse} />
        ) : null}
        <Text
          className={`${data.saveState === "saved" ? "ml-2 " : ""}font-bold text-text-inverse`}
        >
          {data.saveState === "saved"
            ? t("podcast:clip.saved", {
                count,
                formattedCount: formatter.formatNumber(count),
              })
            : t("podcast:clip.saveCount", {
                count,
                formattedCount: formatter.formatNumber(count),
              })}
        </Text>
      </Pressable>
      {errorMessage ? (
        <Text className="mt-2 text-center text-xs text-status-error-fg">
          {formatMessage(errorMessage)}
        </Text>
      ) : null}
    </View>
  );
}

function CoverageSlider({
  value,
  disabled = false,
  onChange,
}: {
  value: PodcastClipCoverage;
  disabled?: boolean;
  onChange: (value: PodcastClipCoverage) => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const { t } = useI18n();
  const widthRef = useRef(0);
  const update = (locationX: number) => {
    if (disabled || widthRef.current <= 0) return;
    const fraction = locationX / widthRef.current;
    const position = I18nManager.isRTL ? 1 - fraction : fraction;
    const next = Math.max(
      0,
      Math.min(3, Math.floor(position * PODCAST_CLIP_COVERAGE_STEPS.length)),
    );
    if (next !== value) onChange(next as PodcastClipCoverage);
  };

  return (
    <View className="mt-2">
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t("podcast:clip.coverageA11y")}
        accessibilityValue={{
          min: 0,
          max: 3,
          now: value,
          text: t(
            `podcast:clip.coverageLevels.${PODCAST_CLIP_COVERAGE_STEPS[value].key}`,
          ),
        }}
        accessibilityState={{ disabled }}
        className="min-h-11 justify-center"
        style={disabled ? themedStyles.disabled : undefined}
        onLayout={(event) => {
          widthRef.current = event.nativeEvent.layout.width;
        }}
        onStartShouldSetResponder={() => !disabled}
        onMoveShouldSetResponder={() => !disabled}
        onResponderGrant={(event) => update(event.nativeEvent.locationX)}
        onResponderMove={(event) => update(event.nativeEvent.locationX)}
        onAccessibilityAction={(event) => {
          if (disabled) return;
          if (event.nativeEvent.actionName === "increment") {
            onChange(Math.min(3, value + 1) as PodcastClipCoverage);
          } else if (event.nativeEvent.actionName === "decrement") {
            onChange(Math.max(0, value - 1) as PodcastClipCoverage);
          }
        }}
        accessibilityActions={[
          { name: "increment", label: t("podcast:clip.moreClips") },
          { name: "decrement", label: t("podcast:clip.fewerClips") },
        ]}
      >
        <View pointerEvents="none" className="flex-row">
          <View
            className="absolute top-0 h-7 justify-center"
            style={{ start: "12.5%", end: "12.5%" }}
          >
            <View
              className="h-0.5 rounded-full"
              style={themedStyles.coverageTrack}
            >
              <View
                className="h-full rounded-full"
                style={[
                  themedStyles.coverageFill,
                  { width: `${(value / 3) * 100}%` },
                ]}
              />
            </View>
          </View>
          {PODCAST_CLIP_COVERAGE_STEPS.map((step, index) => (
            <View key={step.key} className="min-w-0 flex-1">
              <View className="h-7 items-center justify-center">
                {index === value ? (
                  <View
                    className="absolute h-5 w-5 rounded-full"
                    style={themedStyles.coverageHalo}
                  />
                ) : null}
                <View
                  className={
                    index === value
                      ? "h-3 w-3 rounded-full"
                      : "h-1.5 w-1.5 rounded-full"
                  }
                  style={
                    index <= value
                      ? themedStyles.coverageFill
                      : themedStyles.coverageTrack
                  }
                />
              </View>
              <Text
                className="text-center text-[11px] leading-4"
                style={
                  index === value
                    ? themedStyles.selectedCoverageLabel
                    : themedStyles.coverageLabel
                }
              >
                {t(`podcast:clip.coverageLevels.${step.key}`)}
              </Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  coverageFill: { backgroundColor: colors.action.primaryBg },
  coverageHalo: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.15),
  },
  coverageLabel: { color: colors.text.secondary },
  coverageTrack: { backgroundColor: colors.border.strong },
  disabled: { opacity: 0.45 },
  errorSurface: {
    backgroundColor: rgbaToken(colors.status.errorRgb, 0.05),
    borderColor: rgbaToken(colors.status.errorRgb, 0.25),
  },
  loadingSurface: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.subtle,
  },
  planSurface: {
    backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.7),
    borderColor: colors.border.default,
  },
  selectedCoverageLabel: { color: colors.text.primary, fontWeight: "700" },
}));
