import { apiGet } from "@lumoralingo/api";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Beaker, BookOpen, ChevronLeft, Mic, Zap } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { mobileRoutes } from "../../../navigation/routes";
import { trackEvent } from "../../../utils/analyticsTracker";
import { rgbaToken } from "../../../styles/tokens";
import type {
  ConversationTranscriptEvent,
  RealtimeConversationConnectionState,
} from "../../../services/voice/RealtimeConversationClient";
import {
  voicePracticeActivity,
  type ActivityContributionV1,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import { useFocusedActivitySource } from "../../../currentActivity/useFocusedActivitySource";
import MobileRealtimeConversationPanel, {
  type ConversationPhase,
} from "../components/MobileRealtimeConversationPanel";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type VoicePracticeMode = "scenario" | "reading";

type ContinueApiItem = {
  id: string;
  source_type: "epub" | "podcast" | "audiobook";
  title: string;
  subtitle?: string;
  source_id?: string;
};

const SCENARIOS = [
  { key: "daily life", label: "Daily" },
  { key: "travel", label: "Travel" },
  { key: "work meeting", label: "Work" },
] as const;
const TENSES = [
  { key: "present", label: "Present" },
  { key: "past", label: "Past" },
  { key: "future", label: "Future" },
] as const;

export default function VoiceScreen() {
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const [connectionState, setConnectionState] =
    useState<RealtimeConversationConnectionState>("disconnected");
  const [conversationPhase, setConversationPhase] =
    useState<ConversationPhase>("idle");
  const [practiceMode, setPracticeMode] =
    useState<VoicePracticeMode>("scenario");
  const [topic, setTopic] = useState("daily life");
  const [tense, setTense] = useState("present");
  const [selectedReadingSourceId, setSelectedReadingSourceId] = useState("");

  const continueQuery = useQuery({
    queryKey: ["voice-mode", "continue-reading"],
    queryFn: () =>
      apiGet("/api/content/continue") as Promise<{ items?: ContinueApiItem[] }>,
  });
  const readingCandidates = useMemo(
    () =>
      (continueQuery.data?.items ?? []).filter(
        (item) => item.source_type === "epub" && item.source_id,
      ),
    [continueQuery.data?.items],
  );
  const selectedReadingItem =
    readingCandidates.find(
      (item) => item.source_id === selectedReadingSourceId,
    ) ??
    readingCandidates[0] ??
    null;

  useEffect(() => {
    if (!selectedReadingSourceId && readingCandidates[0]?.source_id) {
      setSelectedReadingSourceId(readingCandidates[0].source_id);
    }
  }, [readingCandidates, selectedReadingSourceId]);

  const systemInstruction = useMemo(() => {
    if (practiceMode === "reading" && selectedReadingItem) {
      return `You are an English speaking coach helping the learner practice with the reading source titled "${selectedReadingItem.title}". Ground the conversation in this source, ask the learner to summarize ideas, paraphrase useful sentences, and answer short follow-up questions. Keep responses concise and supportive. Reading source id: ${selectedReadingItem.source_id}.`;
    }
    return `You are an English roleplay coach. Keep responses concise. Current topic: ${topic}. Prefer ${tense} tense in your responses. Ask one follow-up question after each reply.`;
  }, [practiceMode, selectedReadingItem, tense, topic]);

  const connected = connectionState !== "disconnected";
  const canStart = practiceMode === "scenario" || selectedReadingItem != null;
  const contextTitle =
    practiceMode === "reading"
      ? (selectedReadingItem?.title ?? "Reading-linked practice")
      : `${topic} · ${tense}`;
  const voiceActivityResource = useMemo<ActivityResourceRef>(
    () => ({
      type: "voice_practice",
      id:
        practiceMode === "reading"
          ? selectedReadingItem?.source_id || "reading-linked"
          : `scenario:${topic}`,
      title: contextTitle,
      sourceId: selectedReadingItem?.source_id,
      sourceTitle: selectedReadingItem?.title,
    }),
    [contextTitle, practiceMode, selectedReadingItem, topic],
  );
  const voiceActivityContribution = useMemo<ActivityContributionV1>(
    () => ({
      id: "mobile:voice-practice",
      platform: "mobile",
      domain: "voice",
      activity: connected ? "practicing_voice" : "preparing_voice_practice",
      title: "Voice Practice",
      priority: 50,
      updatedAt: new Date().toISOString(),
      resource: voiceActivityResource,
      state: {
        type: "generic",
        kind: "voice_practice",
        data: {
          mode: practiceMode,
          connectionState,
          phase: conversationPhase,
          topic: practiceMode === "scenario" ? topic : undefined,
          tense: practiceMode === "scenario" ? tense : undefined,
        },
      },
    }),
    [
      connected,
      connectionState,
      conversationPhase,
      practiceMode,
      tense,
      topic,
      voiceActivityResource,
    ],
  );

  useFocusedActivitySource("mobile:voice-practice", {
    contribution: voiceActivityContribution,
    role: "primary",
    attention: connected ? "focused" : "visible",
    signature: `${practiceMode}:${voiceActivityResource.id}:${connectionState}:${conversationPhase}:${topic}:${tense}`,
  });

  const handleConversationTranscript = useCallback(
    (event: ConversationTranscriptEvent) => {
      if (event.type !== "transcript.done" || event.role !== "user") return;
      voicePracticeActivity.responseRecorded({
        sourceId: "mobile:voice-practice",
        resource: voiceActivityResource,
        intention:
          practiceMode === "reading" ? "reading_linked" : `scenario:${topic}`,
        step: "conversation_turn",
        id: `mobile:voice-practice:${event.transcript_id}`,
      });
    },
    [practiceMode, topic, voiceActivityResource],
  );

  const trackSessionStart = (profileId: string) => {
    const isReadingMode = practiceMode === "reading" && selectedReadingItem;
    trackEvent({
      event_name: "voice_mode_start",
      module: "voice",
      action: "start_session",
      source_type: isReadingMode ? "epub" : "scenario",
      content_id: isReadingMode
        ? selectedReadingItem.source_id || undefined
        : undefined,
      attributes: isReadingMode
        ? {
            title: selectedReadingItem.title,
            mode: "reading_linked",
            protocol_version: 1,
            profile_id: profileId,
          }
        : {
            topic,
            tense,
            mode: "scenario",
            protocol_version: 1,
            profile_id: profileId,
          },
    });
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View
        className="h-14 flex-row items-center justify-between px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          accessibilityLabel="Back"
          className="p-2 -ml-2"
          onPress={() => router.back()}
        >
          <ChevronLeft color={colors.text.primary} size={24} />
        </TouchableOpacity>
        <View className="flex-row items-center">
          <Zap
            color={colors.text.primary}
            fill={connected ? colors.text.primary : "none"}
            size={19}
          />
          <Text className="text-text-primary font-bold ml-2 font-mono">
            VOICE PRACTICE
          </Text>
        </View>
        <TouchableOpacity
          accessibilityLabel="Open Voice Lab"
          accessibilityState={{ disabled: connected }}
          className="w-9 h-9 rounded-full items-center justify-center bg-surface-canvas border border-border-default"
          disabled={connected}
          onPress={() => router.push(mobileRoutes.voiceLab())}
          style={[
            nativeWindFallbacks.borderDefault,
            connected && themedStyles.disabledAction,
          ]}
        >
          <Beaker color={colors.text.primary} size={16} />
        </TouchableOpacity>
      </View>

      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        {!connected ? (
          <View style={themedStyles.setupCard}>
            <Text style={themedStyles.eyebrow}>Practice mode</Text>
            <View style={themedStyles.choiceRow}>
              <Choice
                active={practiceMode === "scenario"}
                label="Scenario"
                onPress={() => setPracticeMode("scenario")}
              />
              <Choice
                active={practiceMode === "reading"}
                info
                label="Reading-linked"
                onPress={() => setPracticeMode("reading")}
              />
            </View>

            {practiceMode === "scenario" ? (
              <>
                <Text style={themedStyles.eyebrow}>Scenario</Text>
                <View style={themedStyles.choiceRow}>
                  {SCENARIOS.map((option) => (
                    <Choice
                      active={topic === option.key}
                      key={option.key}
                      label={option.label}
                      onPress={() => setTopic(option.key)}
                    />
                  ))}
                </View>
                <Text style={themedStyles.eyebrow}>Target tense</Text>
                <View style={themedStyles.choiceRow}>
                  {TENSES.map((option) => (
                    <Choice
                      active={tense === option.key}
                      info
                      key={option.key}
                      label={option.label}
                      onPress={() => setTense(option.key)}
                    />
                  ))}
                </View>
              </>
            ) : (
              <ReadingSourcePicker
                isLoading={continueQuery.isLoading}
                items={readingCandidates}
                onOpenReading={() => router.push("/reading")}
                onSelect={setSelectedReadingSourceId}
                selectedId={selectedReadingItem?.source_id ?? ""}
              />
            )}
          </View>
        ) : (
          <View style={themedStyles.activeContext}>
            <Mic color={colors.status.success} size={16} />
            <View style={themedStyles.activeContextCopy}>
              <Text style={themedStyles.activeContextLabel}>
                Active practice context
              </Text>
              <Text numberOfLines={1} style={themedStyles.activeContextTitle}>
                {contextTitle}
              </Text>
            </View>
          </View>
        )}

        {canStart ? (
          <MobileRealtimeConversationPanel
            caption="Continuous conversation · live transcripts · natural barge-in"
            initialInstruction={systemInstruction}
            onConnectionStateChange={setConnectionState}
            onPhaseChange={setConversationPhase}
            onSessionStarted={trackSessionStart}
            onTranscript={handleConversationTranscript}
            showInstruction={false}
            startLabel={
              practiceMode === "reading" ? "Start reading practice" : "Connect"
            }
            title="Voice conversation"
          />
        ) : (
          <View style={themedStyles.unavailableCard}>
            <Text style={themedStyles.unavailableTitle}>
              Choose a reading source first
            </Text>
            <Text style={themedStyles.unavailableCopy}>
              Open a reading or Sentence Study session, then return for
              content-linked speaking practice.
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Choice({
  active,
  info = false,
  label,
  onPress,
}: {
  active: boolean;
  info?: boolean;
  label: string;
  onPress: () => void;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[
        themedStyles.choice,
        active && (info ? themedStyles.choiceInfo : themedStyles.choicePrimary),
      ]}
    >
      <Text
        style={[
          themedStyles.choiceText,
          active &&
            (info
              ? themedStyles.choiceTextInfo
              : themedStyles.choiceTextPrimary),
        ]}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function ReadingSourcePicker({
  isLoading,
  items,
  onOpenReading,
  onSelect,
  selectedId,
}: {
  isLoading: boolean;
  items: ContinueApiItem[];
  onOpenReading: () => void;
  onSelect: (sourceId: string) => void;
  selectedId: string;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.readingPicker}>
      <Text style={themedStyles.eyebrow}>Reading source</Text>
      {isLoading ? (
        <Text style={themedStyles.mutedCopy}>
          Loading recent reading sources…
        </Text>
      ) : items.length ? (
        items.slice(0, 3).map((item) => {
          const active = item.source_id === selectedId;
          return (
            <TouchableOpacity
              accessibilityState={{ selected: active }}
              key={item.id}
              onPress={() => onSelect(item.source_id ?? "")}
              style={[
                themedStyles.sourceChoice,
                active && themedStyles.sourceChoiceActive,
              ]}
            >
              <Text numberOfLines={1} style={themedStyles.sourceTitle}>
                {item.title}
              </Text>
              {item.subtitle ? (
                <Text numberOfLines={1} style={themedStyles.sourceSubtitle}>
                  {item.subtitle}
                </Text>
              ) : null}
            </TouchableOpacity>
          );
        })
      ) : (
        <>
          <Text style={themedStyles.mutedCopy}>
            No recent reading source yet. Open Reading first, then return here.
          </Text>
          <TouchableOpacity
            onPress={onOpenReading}
            style={themedStyles.openReadingButton}
          >
            <BookOpen color={colors.text.primary} size={14} />
            <Text style={themedStyles.openReadingText}>Open reading</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  disabledAction: { opacity: 0.4 },
  setupCard: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 16,
    padding: 16,
  },
  eyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    marginBottom: 8,
    marginTop: 4,
    textTransform: "uppercase",
  },
  choiceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 15,
  },
  choice: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 9,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  choicePrimary: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
    borderColor: colors.action.primaryBg,
  },
  choiceInfo: {
    backgroundColor: rgbaToken(colors.status.infoRgb, 0.1),
    borderColor: colors.status.info,
  },
  choiceText: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  choiceTextPrimary: { color: colors.action.primaryBg },
  choiceTextInfo: { color: colors.status.info },
  readingPicker: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
  },
  mutedCopy: { color: colors.text.muted, fontSize: 12, lineHeight: 18 },
  sourceChoice: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
    padding: 11,
  },
  sourceChoiceActive: {
    backgroundColor: rgbaToken(colors.status.infoRgb, 0.1),
    borderColor: colors.status.info,
  },
  sourceTitle: {
    color: colors.text.primary,
    fontSize: 13,
    fontWeight: "600",
  },
  sourceSubtitle: { color: colors.text.muted, fontSize: 10, marginTop: 3 },
  openReadingButton: {
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 7,
    marginTop: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  openReadingText: {
    color: colors.text.primary,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  activeContext: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.status.successRgb, 0.08),
    borderColor: rgbaToken(colors.status.successRgb, 0.4),
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    marginBottom: 14,
    padding: 12,
  },
  activeContextCopy: { flex: 1, marginLeft: 9 },
  activeContextLabel: {
    color: colors.status.success,
    fontSize: 9,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  activeContextTitle: {
    color: colors.text.primary,
    fontSize: 12,
    marginTop: 2,
  },
  unavailableCard: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
  },
  unavailableTitle: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  unavailableCopy: {
    color: colors.text.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 6,
  },
}));
