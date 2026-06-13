import { useEffect, useState } from "react";
import { CheckCircle2, Eye, HelpCircle, RotateCcw } from "lucide-react-native";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";

import { SurfaceCard } from "../../../components/ui/SurfaceCard";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens } from "../../../styles/tokens";

export type PodcastReviewSignalViewModel = {
  sentence_text: string;
  start_time_seconds?: number | null;
  end_time_seconds?: number | null;
};

export function PodcastReviewProgressSummary({
  currentCount,
  totalCount,
  hardAgainCount,
}: {
  currentCount: number;
  totalCount: number;
  hardAgainCount: number;
}) {
  return (
    <View className="flex-row gap-3 mb-4">
      <View
        className="flex-1 rounded-2xl bg-surface-card border border-border-default p-3"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="text-[10px] uppercase tracking-widest text-text-muted">Progress</Text>
        <Text className="text-2xl font-serif font-bold text-text-primary mt-1">
          {currentCount} / {totalCount}
        </Text>
      </View>
      <View
        className="flex-1 rounded-2xl bg-surface-card border border-border-default p-3"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="text-[10px] uppercase tracking-widest text-text-muted">Hard Again</Text>
        <Text className="text-2xl font-serif font-bold text-text-primary mt-1">
          {hardAgainCount}
        </Text>
      </View>
    </View>
  );
}

export function PodcastReviewSignalCard({
  sentenceNumber,
  signal,
  revealed,
  contextVisible,
  onReveal,
  onStillUnclear,
  onGotIt,
}: {
  sentenceNumber: number;
  signal: PodcastReviewSignalViewModel | null;
  revealed: boolean;
  contextVisible: boolean;
  onReveal: () => void;
  onStillUnclear: () => void;
  onGotIt: () => void;
}) {
  return (
    <SurfaceCard variant="glass" className="rounded-3xl p-5">
      <Text className="text-[10px] uppercase tracking-widest text-text-muted font-bold">
        Sentence {sentenceNumber}
      </Text>
      <Text className="text-2xl font-serif font-bold text-text-primary leading-9 mt-4">
        {revealed ? signal?.sentence_text : "Tap Reveal when you are ready."}
      </Text>
      {!revealed ? (
        <Text className="text-text-secondary mt-3 leading-5">
          Try to recall why this podcast sentence was marked unclear before revealing the transcript.
        </Text>
      ) : null}

      {contextVisible ? <PodcastReviewContext signal={signal} /> : null}

      <View className="flex-row flex-wrap gap-2 mt-6">
        <TouchableOpacity
          className="px-4 py-3 rounded-2xl bg-surface-raised border border-border-default flex-row items-center"
          style={nativeWindFallbacks.borderDefault}
          onPress={onReveal}
        >
          <Eye size={14} color={colorTokens.text.secondary} />
          <Text className="ml-2 text-text-secondary text-xs font-bold uppercase">Reveal</Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-4 py-3 rounded-2xl border flex-row items-center"
          style={nativeWindFallbacks.warningSoft}
          onPress={onStillUnclear}
        >
          <HelpCircle size={14} color={colorTokens.status.warning} />
          <Text className="ml-2 text-status-warning-fg text-xs font-bold uppercase">Still Unclear</Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-4 py-3 rounded-2xl bg-action-primary-bg flex-row items-center"
          onPress={onGotIt}
        >
          <CheckCircle2 size={14} color={colorTokens.text.inverse} />
          <Text className="ml-2 text-text-inverse text-xs font-bold uppercase">Got It</Text>
        </TouchableOpacity>
      </View>
    </SurfaceCard>
  );
}

export function PodcastReviewContext({
  signal,
}: {
  signal: PodcastReviewSignalViewModel | null;
}) {
  return (
    <View
      className="mt-5 rounded-2xl bg-surface-raised border border-border-default p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-[10px] uppercase tracking-widest text-text-muted mb-2">Context</Text>
      <Text className="text-text-secondary text-sm leading-5">
        Start {Math.max(0, Math.floor(signal?.start_time_seconds || 0))}s
        {signal?.end_time_seconds != null ? ` · End ${Math.floor(signal.end_time_seconds)}s` : ""}
      </Text>
    </View>
  );
}

export function PodcastReviewCompleteCard({
  onSaveSchedule,
  disabled = false,
}: {
  onSaveSchedule: () => void;
  disabled?: boolean;
}) {
  return (
    <SurfaceCard variant="glass" className="rounded-3xl p-5">
      <CheckCircle2 size={32} color={colorTokens.status.success} />
      <Text className="text-2xl font-serif font-bold text-text-primary mt-4">
        Review pass complete
      </Text>
      <Text className="text-text-secondary mt-2 leading-5">
        Save the session to update this episode's next review schedule.
      </Text>
      <TouchableOpacity
        className="mt-5 rounded-2xl bg-action-primary-bg px-4 py-4 items-center"
        onPress={onSaveSchedule}
        disabled={disabled}
      >
        <Text className="text-text-inverse text-xs font-bold uppercase tracking-widest">
          Save Schedule
        </Text>
      </TouchableOpacity>
    </SurfaceCard>
  );
}

export function PodcastReviewBody({
  currentCount,
  totalCount,
  hardAgainCount,
  reviewComplete,
  sentenceNumber,
  signal,
  revealed,
  contextVisible,
  submitting,
  sessionReady,
  onReveal,
  onStillUnclear,
  onGotIt,
  onSaveSchedule,
  onAbandon,
}: {
  currentCount: number;
  totalCount: number;
  hardAgainCount: number;
  reviewComplete: boolean;
  sentenceNumber: number;
  signal: PodcastReviewSignalViewModel | null;
  revealed: boolean;
  contextVisible: boolean;
  submitting: boolean;
  sessionReady: boolean;
  onReveal: () => void;
  onStillUnclear: () => void;
  onGotIt: () => void;
  onSaveSchedule: () => void;
  onAbandon: () => void;
}) {
  const [abandonArmed, setAbandonArmed] = useState(false);
  const abandonDisabled = submitting || !sessionReady;

  useEffect(() => {
    if (abandonDisabled) {
      setAbandonArmed(false);
    }
  }, [abandonDisabled]);

  const handleAbandon = () => {
    if (abandonDisabled) return;
    if (!abandonArmed) {
      setAbandonArmed(true);
      return;
    }
    setAbandonArmed(false);
    onAbandon();
  };

  return (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{ padding: 16, paddingBottom: 36 }}
      showsVerticalScrollIndicator={false}
    >
      <PodcastReviewProgressSummary
        currentCount={currentCount}
        totalCount={totalCount}
        hardAgainCount={hardAgainCount}
      />

      {reviewComplete ? (
        <PodcastReviewCompleteCard
          onSaveSchedule={onSaveSchedule}
          disabled={submitting}
        />
      ) : (
        <PodcastReviewSignalCard
          sentenceNumber={sentenceNumber}
          signal={signal}
          revealed={revealed}
          contextVisible={contextVisible}
          onReveal={onReveal}
          onStillUnclear={onStillUnclear}
          onGotIt={onGotIt}
        />
      )}

      <TouchableOpacity
        testID="podcast-review-abandon"
        className="mt-4 rounded-2xl bg-surface-card border border-border-default px-4 py-4 flex-row items-center justify-center"
        style={[
          nativeWindFallbacks.borderDefault,
          abandonArmed
            ? {
                borderColor: colorTokens.status.error,
                backgroundColor: colorTokens.status.error,
              }
            : null,
        ]}
        onPress={handleAbandon}
        disabled={abandonDisabled}
      >
        <RotateCcw
          size={14}
          color={abandonArmed ? colorTokens.text.inverse : colorTokens.text.muted}
        />
        <Text
          className={`ml-2 text-xs font-bold uppercase tracking-widest ${
            abandonArmed ? "text-text-inverse" : "text-text-secondary"
          }`}
        >
          {abandonArmed ? "Confirm Abandon Review" : "Abandon Review"}
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}
