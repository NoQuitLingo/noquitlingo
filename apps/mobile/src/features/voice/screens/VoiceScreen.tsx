import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useState, useRef, useEffect, useEffectEvent, useMemo } from "react";
import {
  Mic,
  Volume2,
  X,
  MessageSquare,
  Zap,
  Beaker,
  BookOpen,
} from "lucide-react-native";
import { mobileVoiceClient } from "../../../services/voice/MobileVoiceClient";
import { useSettingsStore } from "@lumoralingo/store";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@lumoralingo/api";
import { mobileRoutes } from "../../../navigation/routes";
import { trackEvent } from "../../../utils/analyticsTracker";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../styles/surfaces";
import { colorTokens, rgbaToken } from "../../../styles/tokens";

interface TranscriptItem {
  id: string;
  text: string;
  isUser: boolean;
}

type VoiceClientEvent = {
  type:
    | "status"
    | "transcript"
    | "audio_start"
    | "audio_end"
    | "error"
    | "interrupted";
  payload?: any;
};

type VoicePracticeMode = "scenario" | "reading";
type VoiceStatus =
  | "disconnected"
  | "connecting"
  | "ready"
  | "listening"
  | "speaking";

type ContinueApiItem = {
  id: string;
  source_type: "epub" | "podcast" | "audiobook";
  title: string;
  subtitle?: string;
  source_id?: string;
};

const GEMINI_VOICES = new Set(["Puck", "Charon", "Kore", "Fenrir", "Aoede"]);

const statusDotStyles: Record<VoiceStatus, { backgroundColor: string }> = {
  disconnected: { backgroundColor: colorTokens.status.error },
  connecting: { backgroundColor: colorTokens.status.warning },
  ready: { backgroundColor: colorTokens.status.success },
  listening: { backgroundColor: colorTokens.status.success },
  speaking: { backgroundColor: colorTokens.status.success },
};

function getGeminiVoiceName(voiceId: string) {
  if (GEMINI_VOICES.has(voiceId)) {
    return voiceId;
  }
  return "Puck";
}

/**
 * @deprecated Legacy mobile Voice Mode retained for direct-route compatibility.
 * Do not add new product features here; Voice Lab remains a separate debug tool.
 */
export default function VoiceScreen() {
  const [status, setStatus] = useState<VoiceStatus>("disconnected");
  const [transcripts, setTranscripts] = useState<TranscriptItem[]>([]);
  const [practiceMode, setPracticeMode] =
    useState<VoicePracticeMode>("scenario");
  const [topic, setTopic] = useState("daily life");
  const [tense, setTense] = useState("present");
  const [selectedReadingSourceId, setSelectedReadingSourceId] = useState("");
  const scrollViewRef = useRef<ScrollView>(null);
  const router = useRouter();

  // Settings
  const { voiceId } = useSettingsStore();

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
    ) ||
    readingCandidates[0] ||
    null;

  const handleTranscript = useEffectEvent((text: string, isUser: boolean) => {
    // Gemini sends partials or fulls? The backend sends "text" chunks.
    // We'll append to current if same speaker, or new bubble if switched.

    // Simplification: Just add new bubble for each message for now.
    // Ideally we debounce/stream update.

    setTranscripts((prev) => [
      ...prev,
      { id: Date.now().toString(), text, isUser },
    ]);

    // Auto-scroll
    setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 100);
  });

  const handleVoiceEvent = useEffectEvent((event: VoiceClientEvent) => {
    switch (event.type) {
      case "status":
        if (event.payload === "connected") setStatus("connecting");
        if (event.payload === "ready") setStatus("ready");
        if (event.payload === "disconnected") setStatus("disconnected");
        break;
      case "transcript":
        handleTranscript(event.payload.text, event.payload.isUser);
        break;
      case "audio_start":
        setStatus("speaking");
        break;
      case "audio_end":
        setStatus("ready");
        break;
      case "error":
        console.error("Voice Error:", event.payload);
        setStatus("disconnected");
        break;
    }
  });

  useEffect(() => {
    // Subscribe to events
    const unsubscribe = mobileVoiceClient.on(handleVoiceEvent);

    return () => {
      unsubscribe();
      mobileVoiceClient.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!selectedReadingSourceId && readingCandidates[0]?.source_id) {
      setSelectedReadingSourceId(readingCandidates[0].source_id);
    }
  }, [readingCandidates, selectedReadingSourceId]);

  const toggleSession = () => {
    if (status === "disconnected") {
      setStatus("connecting");
      const voiceName = getGeminiVoiceName(voiceId);
      const isReadingMode = practiceMode === "reading" && selectedReadingItem;
      const systemInstruction = isReadingMode
        ? `You are an English speaking coach helping the learner practice with the reading source titled "${selectedReadingItem.title}". Ground the conversation in this source, ask the learner to summarize ideas, paraphrase useful sentences, and answer short follow-up questions. Keep responses concise and supportive. Reading source id: ${selectedReadingItem.source_id}.`
        : `You are an English roleplay coach. Keep responses concise. Current topic: ${topic}. Prefer ${tense} tense in your responses. Ask one follow-up question after each reply.`;

      trackEvent({
        event_name: "voice_mode_start",
        module: "voice",
        action: "start_session",
        source_type: isReadingMode ? "epub" : "scenario",
        content_id: isReadingMode
          ? selectedReadingItem.source_id || undefined
          : undefined,
        attributes: isReadingMode
          ? { title: selectedReadingItem.title, mode: "reading_linked" }
          : { topic, tense, mode: "scenario" },
      });

      mobileVoiceClient.connect({
        voiceName,
        systemInstruction,
      });
    } else {
      mobileVoiceClient.disconnect();
      setStatus("disconnected");
    }
  };

  const handlePressIn = () => {
    if (status !== "ready" && status !== "speaking") return;
    setStatus("listening");
    mobileVoiceClient.startRecording();
  };

  const handlePressOut = () => {
    if (status !== "listening") return;
    setStatus("ready"); // Will switch to "speaking" when audio arrives
    mobileVoiceClient.stopRecordingAndSend();
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      {/* Header */}
      <View
        className="h-14 flex-row items-center justify-between px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row items-center">
          <Zap
            size={20}
            color={colorTokens.text.primary}
            fill={status === "disconnected" ? "none" : colorTokens.text.primary}
          />
          <Text className="text-text-primary font-bold ml-2 font-mono">
            NEURAL LINK
          </Text>
          <View style={styles.deprecatedBadge}>
            <Text style={styles.deprecatedBadgeText}>DEPRECATED</Text>
          </View>
        </View>
        <View className="flex-row items-center">
          <TouchableOpacity
            onPress={() => router.push(mobileRoutes.voiceLab())}
            className="w-9 h-9 rounded-full items-center justify-center bg-surface-canvas border border-border-default mr-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Beaker size={16} color={colorTokens.text.primary} />
          </TouchableOpacity>
          <View
            className="w-2 h-2 rounded-full mr-2"
            style={statusDotStyles[status]}
          />
          <Text className="text-text-muted text-xs uppercase font-bold">
            {status}
          </Text>
        </View>
      </View>

      {/* Transcript Area */}
      <ScrollView
        ref={scrollViewRef}
        className="flex-1 px-4 py-4"
        contentContainerStyle={{ paddingBottom: 20 }}
      >
        {transcripts.length === 0 && (
          <View className="items-center justify-center mt-20 opacity-30">
            <MessageSquare size={48} color={colorTokens.text.inverse} />
            <Text className="text-text-muted mt-4 text-center">
              Start the session to practice speaking.
            </Text>
          </View>
        )}

        {transcripts.map((t) => (
          <View
            key={t.id}
            className={`mb-4 max-w-[85%] rounded-2xl p-4 ${
              t.isUser
                ? "self-end bg-action-primary-bg/20 rounded-tr-none"
                : "self-start bg-surface-raised rounded-tl-none border border-border-default"
            }`}
            style={
              t.isUser
                ? nativeWindFallbacks.borderTransparent
                : nativeWindFallbacks.borderDefault
            }
          >
            <Text
              className={`font-serif ${t.isUser ? "text-action-primary-bg" : "text-text-secondary"}`}
            >
              {t.text}
            </Text>
          </View>
        ))}
      </ScrollView>

      {/* Controls */}
      <View
        className="p-6 pb-8 bg-surface-card border-t border-border-default items-center"
        style={nativeWindFallbacks.borderTopDefault}
      >
        {status === "disconnected" && (
          <View className="w-full mb-5">
            <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
              Practice Mode
            </Text>
            <View className="flex-row gap-2 mb-4">
              <TouchableOpacity
                onPress={() => setPracticeMode("scenario")}
                className={`px-3 py-2 rounded-lg border ${
                  practiceMode === "scenario"
                    ? "bg-action-primary-bg/10 border-action-primary-bg"
                    : "bg-surface-raised border-border-default"
                }`}
                style={
                  practiceMode === "scenario"
                    ? nativeWindFallbacks.primarySelected
                    : nativeWindFallbacks.borderDefault
                }
              >
                <Text
                  className={`text-[10px] font-bold uppercase ${
                    practiceMode === "scenario"
                      ? "text-action-primary-bg"
                      : "text-text-muted"
                  }`}
                >
                  Scenario
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setPracticeMode("reading")}
                className={`px-3 py-2 rounded-lg border ${
                  practiceMode === "reading"
                    ? "bg-action-info-bg/10 border-action-info-bg"
                    : "bg-surface-raised border-border-default"
                }`}
                style={
                  practiceMode === "reading"
                    ? nativeWindFallbacks.infoSelected
                    : nativeWindFallbacks.borderDefault
                }
              >
                <Text
                  className={`text-[10px] font-bold uppercase ${
                    practiceMode === "reading"
                      ? "text-action-info-bg"
                      : "text-text-muted"
                  }`}
                >
                  Reading-Linked
                </Text>
              </TouchableOpacity>
            </View>

            {practiceMode === "reading" ? (
              <View
                className="mb-4 rounded-2xl border border-border-default bg-surface-raised p-3"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
                  Reading Source
                </Text>
                {continueQuery.isLoading ? (
                  <Text className="text-text-muted text-sm">
                    Loading recent reading sources...
                  </Text>
                ) : readingCandidates.length === 0 ? (
                  <View>
                    <Text className="text-text-muted text-sm leading-6">
                      No recent reading source yet. Open a reading or
                      sentence-study session first, then come back for
                      content-linked speaking practice.
                    </Text>
                    <TouchableOpacity
                      className="self-start mt-3 rounded-lg border border-border-default bg-surface-canvas px-3 py-2"
                      style={nativeWindFallbacks.borderDefault}
                      onPress={() => router.push("/reading")}
                    >
                      <View className="flex-row items-center">
                        <BookOpen size={14} color={colorTokens.text.primary} />
                        <Text className="text-text-primary text-xs font-bold uppercase ml-2">
                          Open Reading
                        </Text>
                      </View>
                    </TouchableOpacity>
                  </View>
                ) : (
                  readingCandidates.slice(0, 3).map((item) => {
                    const active =
                      item.source_id === (selectedReadingItem?.source_id || "");
                    return (
                      <TouchableOpacity
                        key={item.id}
                        onPress={() =>
                          setSelectedReadingSourceId(item.source_id || "")
                        }
                        className={`rounded-xl border px-3 py-3 mb-2 ${
                          active
                            ? "bg-action-info-bg/10 border-action-info-bg"
                            : "bg-surface-canvas border-border-default"
                        }`}
                        style={
                          active
                            ? nativeWindFallbacks.infoSelected
                            : nativeWindFallbacks.borderDefault
                        }
                      >
                        <Text
                          className="text-text-primary font-semibold"
                          numberOfLines={1}
                        >
                          {item.title}
                        </Text>
                        {item.subtitle ? (
                          <Text
                            className="text-text-muted text-xs mt-1"
                            numberOfLines={1}
                          >
                            {item.subtitle}
                          </Text>
                        ) : null}
                      </TouchableOpacity>
                    );
                  })
                )}
              </View>
            ) : null}

            {practiceMode === "scenario" ? (
              <>
                <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
                  Scenario
                </Text>
                <View className="flex-row gap-2 mb-3">
                  {[
                    { key: "daily life", label: "Daily" },
                    { key: "travel", label: "Travel" },
                    { key: "work meeting", label: "Work" },
                  ].map((opt) => (
                    <TouchableOpacity
                      key={opt.key}
                      onPress={() => setTopic(opt.key)}
                      className={`px-3 py-1.5 rounded-lg border ${
                        topic === opt.key
                          ? "bg-action-primary-bg/10 border-action-primary-bg"
                          : "bg-surface-raised border-border-default"
                      }`}
                      style={
                        topic === opt.key
                          ? nativeWindFallbacks.primarySelected
                          : nativeWindFallbacks.borderDefault
                      }
                    >
                      <Text
                        className={`text-[10px] font-bold uppercase ${
                          topic === opt.key
                            ? "text-action-primary-bg"
                            : "text-text-muted"
                        }`}
                      >
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
                  Target Tense
                </Text>
                <View className="flex-row gap-2">
                  {[
                    { key: "present", label: "Present" },
                    { key: "past", label: "Past" },
                    { key: "future", label: "Future" },
                  ].map((opt) => (
                    <TouchableOpacity
                      key={opt.key}
                      onPress={() => setTense(opt.key)}
                      className={`px-3 py-1.5 rounded-lg border ${
                        tense === opt.key
                          ? "bg-action-info-bg/10 border-action-info-bg"
                          : "bg-surface-raised border-border-default"
                      }`}
                      style={
                        tense === opt.key
                          ? nativeWindFallbacks.infoSelected
                          : nativeWindFallbacks.borderDefault
                      }
                    >
                      <Text
                        className={`text-[10px] font-bold uppercase ${
                          tense === opt.key
                            ? "text-action-info-bg"
                            : "text-text-muted"
                        }`}
                      >
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </>
            ) : null}
          </View>
        )}

        {status === "disconnected" ? (
          <TouchableOpacity
            className="w-full bg-action-primary-bg py-4 rounded-full flex-row items-center justify-center shadow-lg shadow-action-primary-bg/20"
            onPress={toggleSession}
            disabled={practiceMode === "reading" && !selectedReadingItem}
          >
            <Mic size={24} color={colorTokens.text.inverse} />
            <Text className="text-action-primary-fg font-bold text-lg ml-2">
              {practiceMode === "reading" ? "START READING MODE" : "CONNECT"}
            </Text>
          </TouchableOpacity>
        ) : (
          <View className="flex-row items-center gap-6 w-full justify-center">
            <TouchableOpacity
              className="w-12 h-12 rounded-full bg-surface-raised border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => {
                mobileVoiceClient.disconnect();
                setStatus("disconnected");
              }}
            >
              <X size={20} color={colorTokens.status.error} />
            </TouchableOpacity>

            <TouchableOpacity
              className={`w-24 h-24 rounded-full items-center justify-center border-4 ${
                status === "listening"
                  ? "bg-action-destructive-bg/20 border-action-destructive-bg"
                  : status === "speaking"
                    ? "bg-action-info-bg/20 border-action-info-bg"
                    : "bg-action-primary-bg/20 border-action-primary-bg"
              }`}
              style={
                status === "listening"
                  ? nativeWindFallbacks.dangerSelected
                  : status === "speaking"
                    ? nativeWindFallbacks.infoSelected
                    : nativeWindFallbacks.primarySelected
              }
              onPressIn={handlePressIn}
              onPressOut={handlePressOut}
              activeOpacity={0.8}
            >
              {status === "listening" ? (
                <Mic size={40} color={colorTokens.status.error} />
              ) : status === "speaking" ? (
                <Volume2 size={40} color={colorTokens.status.info} />
              ) : (
                <Mic size={40} color={colorTokens.text.primary} />
              )}
            </TouchableOpacity>

            <View className="w-12 h-12" />
          </View>
        )}

        {status !== "disconnected" && (
          <Text className="text-text-muted text-xs mt-4 font-mono">
            {status === "listening" ? "LISTENING..." : "HOLD TO SPEAK"}
          </Text>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  deprecatedBadge: {
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.14),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.55),
    borderRadius: 6,
    borderWidth: 1,
    marginLeft: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  deprecatedBadgeText: {
    color: colorTokens.status.warning,
    fontSize: 10,
    fontWeight: "700",
  },
});
