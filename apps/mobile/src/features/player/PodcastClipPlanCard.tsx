import type {
  PodcastClipPlanConfirmResponse,
  PodcastClipPlanResponse,
} from "@lumoralingo/api";
import {
  PODCAST_CLIP_COVERAGE_STEPS,
  usePodcastClipPlan,
  type PodcastClipCoverage,
} from "@lumoralingo/shared";
import { Check, Info, Scissors, Sparkles } from "lucide-react-native";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";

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
  const { data, actions } = controller;
  const [detailsVisible, setDetailsVisible] = useState(false);
  const errorMessage = data.error
    ? getMobileActionFailureFeedback(data.error, {
        title: "Clip Plan unavailable",
        message: "Could not build the Clip Plan.",
      }).message
    : null;

  if (errorMessage && !data.plan) {
    return (
      <View
        className="mt-3 rounded-2xl border border-border-default bg-surface-card p-4"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="font-bold text-status-error-fg">
          Clip Plan unavailable
        </Text>
        <Text className="mt-1 text-xs leading-5 text-text-secondary">
          {errorMessage}
        </Text>
      </View>
    );
  }

  if (data.loading || !data.plan || !data.snapshot) {
    return (
      <View
        className="mt-3 flex-row items-center rounded-2xl border border-border-default bg-surface-card p-4"
        style={nativeWindFallbacks.borderDefault}
      >
        <ActivityIndicator color={colorTokens.text.muted} />
        <Text className="ml-3 text-sm text-text-muted">
          Finding useful moments…
        </Text>
      </View>
    );
  }

  const count = data.snapshot.clipCount;
  const automaticCount = Math.max(0, count - data.plan.manual_count);

  return (
    <View
      className="mt-3 rounded-2xl border border-border-default bg-surface-card p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-start gap-3">
        <View
          className="h-9 w-9 items-center justify-center rounded-xl"
          style={styles.iconSurface}
        >
          <Sparkles size={17} color={colorTokens.action.primaryBg} />
        </View>
        <View className="min-w-0 flex-1">
          <Text className="font-bold text-text-primary">
            Create review Clips
          </Text>
          <Text className="mt-0.5 text-xs text-text-muted">
            {data.plan.candidate_count} useful moments · repeats merged
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Why these moments were selected"
          accessibilityState={{ expanded: detailsVisible }}
          className="h-8 w-8 items-center justify-center rounded-full"
          onPress={() => setDetailsVisible((value) => !value)}
        >
          <Info size={17} color={colorTokens.text.muted} />
        </Pressable>
      </View>

      {detailsVisible ? (
        <Text className="mt-3 rounded-xl bg-surface-raised p-3 text-xs leading-5 text-text-secondary">
          Strong moments combine replays, slower playback, lookups, bookmarks,
          and unclear marks. Manual Clips are always kept.
        </Text>
      ) : null}

      <View className="mt-5 flex-row items-center justify-between">
        <Text className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
          Coverage
        </Text>
        <Text className="text-sm font-bold text-text-primary">
          {data.snapshot.coverageLabel}
        </Text>
      </View>
      <CoverageSlider
        value={data.coverage}
        disabled={data.saveState !== "idle"}
        onChange={actions.setCoverage}
      />

      <View className="mt-4 flex-row gap-2">
        <View className="flex-1 rounded-xl bg-surface-raised p-3">
          <Text className="text-[10px] uppercase text-text-muted">Save</Text>
          <Text className="mt-1 text-lg font-bold text-text-primary">
            {count} Clips
          </Text>
        </View>
        <View className="flex-1 rounded-xl bg-surface-raised p-3">
          <Text className="text-[10px] uppercase text-text-muted">
            First pass
          </Text>
          <Text className="mt-1 text-lg font-bold text-text-primary">
            ~{data.snapshot.estimatedMinutes} min
          </Text>
        </View>
      </View>

      <View className="mt-3 flex-row items-center">
        <Scissors size={14} color={colorTokens.action.primaryBg} />
        <Text className="ml-2 text-xs text-text-secondary">
          {data.plan.manual_count} manual + {automaticCount} strongest signals
        </Text>
      </View>

      <Pressable
        accessibilityRole="button"
        disabled={data.saveState !== "idle" || count === 0}
        className="mt-4 flex-row items-center justify-center rounded-full bg-text-primary px-4 py-3"
        style={count === 0 ? styles.disabled : undefined}
        onPress={() => {
          void actions.save();
        }}
      >
        {data.saveState === "saving" ? (
          <ActivityIndicator color={colorTokens.text.inverse} />
        ) : data.saveState === "saved" ? (
          <Check size={17} color={colorTokens.text.inverse} />
        ) : (
          <Scissors size={17} color={colorTokens.text.inverse} />
        )}
        <Text className="ml-2 font-bold text-text-inverse">
          {data.saveState === "saved"
            ? `${count} Clips saved`
            : `Save ${count} Clips`}
        </Text>
      </Pressable>
      {errorMessage ? (
        <Text className="mt-2 text-center text-xs text-status-error-fg">
          {errorMessage}
        </Text>
      ) : null}
      <Text className="mt-2 text-center text-[10px] leading-4 text-text-muted">
        They appear as New Clips. Scheduling starts after the first answer.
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
        accessibilityLabel="Clip coverage"
        accessibilityValue={{
          min: 0,
          max: 3,
          now: value,
          text: PODCAST_CLIP_COVERAGE_STEPS[value].label,
        }}
        accessibilityState={{ disabled }}
        className="h-8 justify-center"
        style={disabled ? styles.disabled : undefined}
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
          { name: "increment", label: "More Clips" },
          { name: "decrement", label: "Fewer Clips" },
        ]}
      >
        <View className="h-1.5 rounded-full bg-surface-raised" />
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
          <Text key={step.label} className="text-[9px] text-text-muted">
            {step.label}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  disabled: { opacity: 0.45 },
  iconSurface: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
  },
});
