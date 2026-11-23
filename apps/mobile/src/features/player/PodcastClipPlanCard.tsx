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
import { Check, Info, ListMusic, Scissors } from "lucide-react-native";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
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
  const { colors, nativeWindFallbacks } = useMobileTheme();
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
  const automaticCount = Math.max(0, count - data.plan.manual_count);

  return (
    <View
      className="mb-3 rounded-2xl border border-border-default p-3"
      style={themedStyles.planSurface}
    >
      <View className="flex-row items-start gap-3">
        <View
          className="h-9 w-9 items-center justify-center rounded-xl"
          style={themedStyles.iconSurface}
        >
          <ListMusic size={17} color={colors.action.primaryBg} />
        </View>
        <View className="min-w-0 flex-1">
          <Text className="font-semibold text-text-primary">
            {t("podcast:clip.createTitle")}
          </Text>
          <Text className="mt-0.5 text-xs text-text-muted">
            {t("podcast:clip.usefulMoments", {
              count: data.plan.candidate_count,
              formattedCount: formatter.formatNumber(data.plan.candidate_count),
            })}
          </Text>
        </View>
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
        <Text
          className="mt-3 rounded-xl border border-border-subtle bg-surface-card p-3 text-xs leading-5 text-text-secondary"
          style={nativeWindFallbacks.borderSubtle}
        >
          {t("podcast:clip.selectionExplanation")}
        </Text>
      ) : null}

      <View className="mt-5 flex-row items-center justify-between">
        <Text className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
          {t("podcast:clip.coverage")}
        </Text>
        <Text className="text-sm font-bold text-text-primary">
          {t(`podcast:clip.coverageLevels.${data.snapshot.coverageKey}`)}
        </Text>
      </View>
      <CoverageSlider
        value={data.coverage}
        disabled={data.saveState === "saving"}
        onChange={actions.setCoverage}
      />

      <View className="mt-4 flex-row gap-2">
        <View
          className="flex-1 rounded-xl border border-border-subtle bg-surface-card p-3"
          style={nativeWindFallbacks.borderSubtle}
        >
          <Text className="text-[10px] uppercase text-text-muted">
            {t("podcast:clip.save")}
          </Text>
          <Text className="mt-1 text-lg font-semibold text-text-primary">
            {t("podcast:clip.clipCount", {
              count,
              formattedCount: formatter.formatNumber(count),
            })}
          </Text>
        </View>
        <View
          className="flex-1 rounded-xl border border-border-subtle bg-surface-card p-3"
          style={nativeWindFallbacks.borderSubtle}
        >
          <Text className="text-[10px] uppercase text-text-muted">
            {t("podcast:clip.firstPass")}
          </Text>
          <Text className="mt-1 text-lg font-semibold text-text-primary">
            {t("podcast:clip.estimatedMinutes", {
              time: formatter.formatDuration(
                data.snapshot.estimatedMinutes * 60,
                { maxUnits: 1, unitDisplay: "short" },
              ),
            })}
          </Text>
        </View>
      </View>

      <View className="mt-3 flex-row items-center">
        <Scissors size={14} color={colors.action.primaryBg} />
        <Text className="ml-2 text-xs text-text-secondary">
          {t("podcast:clip.selectionSummary", {
            manual: formatter.formatNumber(data.plan.manual_count),
            automatic: formatter.formatNumber(automaticCount),
          })}
        </Text>
      </View>

      <Pressable
        accessibilityRole="button"
        disabled={data.saveState !== "idle" || count === 0}
        className="mt-4 flex-row items-center justify-center rounded-xl bg-action-primary-bg px-4 py-3"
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
      <Text className="mt-2 text-center text-[10px] leading-4 text-text-muted">
        {t("podcast:clip.scheduleHint")}
      </Text>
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
  const [width, setWidth] = useState(0);
  const widthRef = useRef(0);
  const update = (locationX: number) => {
    if (disabled || widthRef.current <= 0) return;
    const next = Math.max(
      0,
      Math.min(3, Math.round((locationX / widthRef.current) * 3)),
    );
    onChange(next as PodcastClipCoverage);
  };
  const onLayout = (event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    widthRef.current = next;
    setWidth(next);
  };

  return (
    <View className="mt-3">
      <View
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
        className="h-8 justify-center"
        style={disabled ? themedStyles.disabled : undefined}
        onLayout={onLayout}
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
        <View
          className="h-1.5 rounded-full"
          style={themedStyles.coverageTrack}
        />
        {width > 0 ? (
          <View
            pointerEvents="none"
            className="absolute h-5 w-5 rounded-full border-2 border-surface-card bg-action-primary-bg"
            style={{ left: (value / 3) * (width - 20) }}
          />
        ) : null}
      </View>
      <View className="flex-row justify-between">
        {PODCAST_CLIP_COVERAGE_STEPS.map((step) => (
          <Text key={step.key} className="text-[9px] text-text-muted">
            {t(`podcast:clip.coverageLevels.${step.key}`)}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  coverageTrack: { backgroundColor: colors.border.strong },
  disabled: { opacity: 0.45 },
  errorSurface: {
    backgroundColor: rgbaToken(colors.status.errorRgb, 0.05),
    borderColor: rgbaToken(colors.status.errorRgb, 0.25),
  },
  iconSurface: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
  },
  loadingSurface: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.subtle,
  },
  planSurface: {
    backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.7),
    borderColor: colors.border.default,
  },
}));
