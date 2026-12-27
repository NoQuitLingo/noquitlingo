import { useEffect, useState } from "react";
import { CheckCircle2, Eye, HelpCircle, RotateCcw } from "lucide-react-native";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { SurfaceCard } from "../../../components/ui/SurfaceCard";
import { confirmNativeDialog } from "../../../components/ui/nativeDialog";

import { useMobileTheme } from "../../../theme/mobileThemeContext";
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
  const { nativeWindFallbacks } = useMobileTheme();
  const { formatter, t } = useI18n();
  return (
    <View className="flex-row gap-3 mb-4">
      <View
        className="flex-1 rounded-2xl bg-surface-card border border-border-default p-3"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="text-[10px] uppercase tracking-widest text-text-muted">
          {t("podcast:review.progress")}
        </Text>
        <Text className="text-2xl font-serif font-bold text-text-primary mt-1">
          {t("podcast:review.progressPosition", {
            current: formatter.formatNumber(currentCount),
            total: formatter.formatNumber(totalCount),
          })}
        </Text>
      </View>
      <View
        className="flex-1 rounded-2xl bg-surface-card border border-border-default p-3"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="text-[10px] uppercase tracking-widest text-text-muted">
          {t("podcast:review.hardAgain")}
        </Text>
        <Text className="text-2xl font-serif font-bold text-text-primary mt-1">
          {formatter.formatNumber(hardAgainCount)}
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
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  return (
    <SurfaceCard variant="glass" className="rounded-3xl p-5">
      <Text className="text-[10px] uppercase tracking-widest text-text-muted font-bold">
        {t("podcast:review.sentence", {
          number: formatter.formatNumber(sentenceNumber),
        })}
      </Text>
      <Text className="text-2xl font-serif font-bold text-text-primary leading-9 mt-4">
        {revealed ? signal?.sentence_text : t("podcast:review.revealPrompt")}
      </Text>
      {!revealed ? (
        <Text className="text-text-secondary mt-3 leading-5">
          {t("podcast:review.recallPrompt")}
        </Text>
      ) : null}

      {contextVisible ? <PodcastReviewContext signal={signal} /> : null}

      <View className="flex-row flex-wrap gap-2 mt-6">
        <TouchableOpacity
          className="px-4 py-3 rounded-2xl bg-surface-raised border border-border-default flex-row items-center"
          style={nativeWindFallbacks.borderDefault}
          onPress={onReveal}
        >
          <Eye size={14} color={colors.text.secondary} />
          <Text className="ml-2 text-text-secondary text-xs font-bold uppercase">
            {t("podcast:review.reveal")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-4 py-3 rounded-2xl border flex-row items-center"
          style={nativeWindFallbacks.warningSoft}
          onPress={onStillUnclear}
        >
          <HelpCircle size={14} color={colors.status.warning} />
          <Text className="ml-2 text-status-warning-fg text-xs font-bold uppercase">
            {t("podcast:review.stillUnclear")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-4 py-3 rounded-2xl bg-action-primary-bg flex-row items-center"
          onPress={onGotIt}
        >
          <CheckCircle2 size={14} color={colors.text.inverse} />
          <Text className="ml-2 text-text-inverse text-xs font-bold uppercase">
            {t("podcast:review.gotIt")}
          </Text>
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
  const { nativeWindFallbacks } = useMobileTheme();
  const { formatter, t } = useI18n();
  const start = t("podcast:review.startAt", {
    time: formatter.formatDuration(
      Math.max(0, Math.floor(signal?.start_time_seconds || 0)),
      { maxUnits: 1, unitDisplay: "short" },
    ),
  });
  const end =
    signal?.end_time_seconds != null
      ? t("podcast:review.endAt", {
          time: formatter.formatDuration(Math.floor(signal.end_time_seconds), {
            maxUnits: 1,
            unitDisplay: "short",
          }),
        })
      : null;
  return (
    <View
      className="mt-5 rounded-2xl bg-surface-raised border border-border-default p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-[10px] uppercase tracking-widest text-text-muted mb-2">
        {t("podcast:review.context")}
      </Text>
      <Text className="text-text-secondary text-sm leading-5">
        {end ? t("podcast:review.contextRange", { start, end }) : start}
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
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return (
    <SurfaceCard variant="glass" className="rounded-3xl p-5">
      <CheckCircle2 size={32} color={colors.status.success} />
      <Text className="text-2xl font-serif font-bold text-text-primary mt-4">
        {t("podcast:review.passComplete")}
      </Text>
      <Text className="text-text-secondary mt-2 leading-5">
        {t("podcast:review.passCompleteMessage")}
      </Text>
      <TouchableOpacity
        className="mt-5 rounded-2xl bg-action-primary-bg px-4 py-4 items-center"
        onPress={onSaveSchedule}
        disabled={disabled}
      >
        <Text className="text-text-inverse text-xs font-bold uppercase tracking-widest">
          {t("podcast:review.saveSchedule")}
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
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { t } = useI18n();
  const abandonDisabled = submitting || !sessionReady;

  const handleAbandon = async () => {
    if (abandonDisabled) return;
    const confirmed = await confirmNativeDialog({
      title: describeMessage("podcast:review.abandonTitle"),
      message: describeMessage("podcast:review.abandonMessage"),
      confirmLabel: describeMessage("podcast:review.abandon"),
      role: "destructive",
    });
    if (confirmed) onAbandon();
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
        style={nativeWindFallbacks.borderDefault}
        onPress={() => void handleAbandon()}
        disabled={abandonDisabled}
      >
        <RotateCcw size={14} color={colors.text.muted} />
        <Text className="ml-2 text-xs font-bold uppercase tracking-widest text-text-secondary">
          {t("podcast:review.abandonReview")}
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}
