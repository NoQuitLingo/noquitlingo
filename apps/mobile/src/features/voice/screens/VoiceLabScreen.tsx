import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  StyleSheet,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { File } from "expo-file-system";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioRecorder,
} from "expo-audio";
import { authFetch, authService, apiGet } from "@lumoralingo/api";
import { createBackendResolver } from "@lumoralingo/shared";
import {
  ChevronLeft,
  Beaker,
  Mic,
  Volume2,
  Bot,
  Cloud,
  Globe2,
  Info,
  Radio,
  RefreshCw,
  Send,
  Zap,
} from "lucide-react-native";
import { getApiBaseUrl } from "../../../lib/platform-init";
import {
  createMobileAudioRecorder,
  MOBILE_VOICE_RECORDING_OPTIONS,
} from "../../../utils/mobileAudio";
import { rgbaToken, type ColorTokens } from "../../../styles/tokens";
import { showNativeAlert } from "../../../components/ui/nativeDialog";
import { getTranscriptionFailureFeedback } from "../../transcription/transcriptionFailureFeedback";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import { playAuthenticatedTts, stopTtsPlayback } from "../../../utils/ttsAudio";
import MobileInteractiveTTSPanel from "../components/MobileInteractiveTTSPanel";
import MobileRealtimeConversationPanel from "../components/MobileRealtimeConversationPanel";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type Provider = "google" | "deepgram" | "elevenlabs" | "dashscope";
type VoiceOption = string | { id: string; name: string };

interface VoiceLabProviderConfig {
  voices?: VoiceOption[];
  models?: string[];
  [key: string]: unknown;
}

type VoiceLabConfig = Partial<Record<Provider, VoiceLabProviderConfig>>;
type VoiceLabTab = "loop" | Provider;
type DeepgramSubTab = "live" | "agent" | "tools";

type VoiceLabHttpFailure = Error & {
  status: number;
  details?: unknown;
};

const createVoiceLabHttpFailure = async (
  response: Response,
  fallbackMessage: string,
): Promise<VoiceLabHttpFailure> => {
  let details: unknown;
  let message = fallbackMessage;
  try {
    const payload = (await response.json()) as {
      detail?: string | { message?: string; code?: string };
    };
    details = payload.detail;
    if (typeof payload.detail === "string" && payload.detail.trim()) {
      message = payload.detail.trim();
    } else if (
      payload.detail &&
      typeof payload.detail === "object" &&
      typeof payload.detail.message === "string" &&
      payload.detail.message.trim()
    ) {
      message = payload.detail.message.trim();
    }
  } catch {
    // Keep the stable fallback message.
  }

  const failure = new Error(message) as VoiceLabHttpFailure;
  failure.status = response.status;
  failure.details = details;
  return failure;
};
type ConversationLoopStatus =
  | "idle"
  | "recording"
  | "captured"
  | "transcribing"
  | "thinking"
  | "synthesizing"
  | "playing"
  | "error";

const SUPPORTED_PROVIDERS: Provider[] = [
  "google",
  "deepgram",
  "elevenlabs",
  "dashscope",
];

const PROVIDER_LABELS: Record<Provider, string> = {
  google: "Google Gemini",
  deepgram: "Deepgram",
  elevenlabs: "ElevenLabs",
  dashscope: "Dashscope",
};

function getVoiceLabel(voice: VoiceOption | undefined): string {
  if (!voice) {
    return "default";
  }
  return typeof voice === "string" ? voice : voice.name;
}

function getProviderAccent(provider: Provider, colors: ColorTokens): string {
  if (provider === "deepgram") return colors.action.infoBg;
  if (provider === "google") return colors.status.info;
  if (provider === "elevenlabs") return colors.status.warning;
  return colors.status.success;
}

export default function VoiceLabScreen() {
  const { colors, surfaces, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<VoiceLabTab>("loop");
  const [deepgramSubTab, setDeepgramSubTab] = useState<DeepgramSubTab>("live");
  const [loopSttProvider, setLoopSttProvider] = useState<Provider>("deepgram");
  const [ttsText, setTtsText] = useState("Hello, this is a speech test.");
  const [ttsValidationMessage, setTtsValidationMessage] = useState("");
  const [llmOutput, setLlmOutput] = useState("");
  const [loadingTts, setLoadingTts] = useState(false);
  const [loopRunning, setLoopRunning] = useState(false);
  const [loopStatus, setLoopStatus] = useState<ConversationLoopStatus>("idle");
  const [loopLogs, setLoopLogs] = useState<string[]>([]);
  const [recordingState, setRecordingState] = useState<
    "idle" | "recording" | "captured"
  >("idle");
  const [recordingUri, setRecordingUri] = useState<string | null>(null);
  const [recordingMimeType, setRecordingMimeType] = useState<string | null>(
    null,
  );
  const [transcript, setTranscript] = useState("");
  const [loadingStt, setLoadingStt] = useState(false);
  const [liveStatus, setLiveStatus] = useState("offline");
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const [activeRealtimePanel, setActiveRealtimePanel] = useState<
    "interactive" | "conversation" | null
  >(null);

  const recordingRef = useRef<AudioRecorder | null>(null);
  const playbackSoundRef = useRef<AudioPlayer | null>(null);
  const sttRequestRef = useRef<AbortController | null>(null);
  const ttsRequestRef = useRef<AbortController | null>(null);
  const ttsGenerationRef = useRef(0);
  const liveSocketRef = useRef<WebSocket | null>(null);

  const {
    data,
    error: configFailure,
    isLoading,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["voice-lab", "config"],
    queryFn: () => apiGet("/api/voice-lab/config") as Promise<VoiceLabConfig>,
  });

  useEffect(() => {
    if (configFailure) {
      reportMobileActionFailure(configFailure, {
        operation: "voice_lab.service_options.load",
      });
    }
  }, [configFailure]);

  const availableProviders = useMemo(() => {
    const keys = Object.keys(data || {}).filter((key): key is Provider =>
      SUPPORTED_PROVIDERS.includes(key as Provider),
    );
    return keys.length > 0 ? keys : SUPPORTED_PROVIDERS;
  }, [data]);

  const provider: Provider = activeTab === "loop" ? loopSttProvider : activeTab;
  const providerConfig = data?.[provider] ?? {};
  const availableVoices = providerConfig.voices ?? [];
  const availableModels = providerConfig.models ?? [];

  const appendLiveLog = (message: string) => {
    const timestamp = new Date().toLocaleTimeString();
    setLiveLogs((prev) => [...prev, `[${timestamp}] ${message}`].slice(-20));
  };

  const appendLoopLog = (message: string) => {
    const timestamp = new Date().toLocaleTimeString();
    setLoopLogs((prev) => [...prev, `[${timestamp}] ${message}`].slice(-12));
  };

  const cleanupRecording = useCallback(async () => {
    if (!recordingRef.current) {
      return;
    }
    try {
      await recordingRef.current.stop();
    } catch {
      // Ignore teardown errors when the recorder is already stopped.
    }
    recordingRef.current = null;
  }, []);

  const cleanupPlayback = useCallback(async () => {
    const sound = playbackSoundRef.current;
    playbackSoundRef.current = null;
    await stopTtsPlayback(sound);
  }, []);

  const handleRealtimeStateChange = useCallback(
    (
      panel: "interactive" | "conversation",
      state: "disconnected" | "connecting" | "ready" | "closing",
    ) => {
      setActiveRealtimePanel((current) =>
        state === "disconnected" ? (current === panel ? null : current) : panel,
      );
      if (state !== "disconnected") {
        sttRequestRef.current?.abort();
        sttRequestRef.current = null;
        setLoadingStt(false);
        void cleanupPlayback();
        void cleanupRecording();
        setRecordingState("idle");
      }
    },
    [cleanupPlayback, cleanupRecording],
  );

  const handleInteractiveStateChange = useCallback(
    (state: "disconnected" | "connecting" | "ready" | "closing") =>
      handleRealtimeStateChange("interactive", state),
    [handleRealtimeStateChange],
  );
  const handleConversationStateChange = useCallback(
    (state: "disconnected" | "connecting" | "ready" | "closing") =>
      handleRealtimeStateChange("conversation", state),
    [handleRealtimeStateChange],
  );

  const disconnectLiveProbe = useCallback((updateState = true) => {
    const socket = liveSocketRef.current;
    if (!socket) return;
    liveSocketRef.current = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.close();
    if (updateState) setLiveStatus("offline");
  }, []);

  useEffect(() => {
    return () => {
      ttsGenerationRef.current += 1;
      sttRequestRef.current?.abort();
      ttsRequestRef.current?.abort();
      void cleanupPlayback();
      void cleanupRecording();
      disconnectLiveProbe(false);
    };
  }, [cleanupPlayback, cleanupRecording, disconnectLiveProbe]);

  const handleTtsTest = async () => {
    if (!ttsText.trim()) {
      setTtsValidationMessage("Enter some text to generate speech.");
      return;
    }

    setTtsValidationMessage("");
    const generation = ttsGenerationRef.current + 1;
    ttsGenerationRef.current = generation;
    ttsRequestRef.current?.abort();
    const controller = new AbortController();
    ttsRequestRef.current = controller;
    setLoadingTts(true);
    try {
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
      });
      const sound = await playAuthenticatedTts(
        ttsText.trim(),
        playbackSoundRef.current,
        {},
        controller.signal,
      );
      if (ttsGenerationRef.current !== generation) {
        await stopTtsPlayback(sound);
        return;
      }
      playbackSoundRef.current = sound;
    } catch (error) {
      if (controller.signal.aborted) return;
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Speech not generated",
            message: "We couldn't generate speech audio. Try again.",
          },
          { operation: "voice_lab.speech.generate" },
        ),
      );
    } finally {
      if (ttsRequestRef.current === controller) ttsRequestRef.current = null;
      if (ttsGenerationRef.current === generation) setLoadingTts(false);
    }
  };

  const startRecording = async (): Promise<boolean> => {
    try {
      await cleanupRecording();
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        throw new Error("Microphone permission is required.");
      }
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
      });

      const recording = createMobileAudioRecorder(
        MOBILE_VOICE_RECORDING_OPTIONS,
      );
      await recording.prepareToRecordAsync();
      await recording.record();
      recordingRef.current = recording;
      setRecordingState("recording");
      setTranscript("");
      setRecordingUri(null);
      setRecordingMimeType(null);
      return true;
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Microphone unavailable",
            message:
              "We couldn't start the microphone. Check permission and try again.",
          },
          { operation: "voice_lab.recording.start" },
        ),
      );
      return false;
    }
  };

  const stopRecording = async (): Promise<boolean> => {
    if (!recordingRef.current) {
      return false;
    }

    try {
      await recordingRef.current.stop();
      const uri = recordingRef.current.uri;
      recordingRef.current = null;

      if (!uri) {
        throw new Error("No audio file was captured.");
      }

      setRecordingUri(uri);
      setRecordingMimeType(uri.endsWith(".wav") ? "audio/wav" : "audio/mp4");
      setRecordingState("captured");
      return true;
    } catch (error) {
      recordingRef.current = null;
      setRecordingState("idle");
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Recording not saved",
            message: "We couldn't finish the recording. Try again.",
          },
          { operation: "voice_lab.recording.stop" },
        ),
      );
      return false;
    }
  };

  const handleTranscribe = async () => {
    if (!recordingUri || !recordingMimeType) {
      setTranscript("Record a short sample first.");
      return;
    }

    sttRequestRef.current?.abort();
    const controller = new AbortController();
    sttRequestRef.current = controller;
    setLoadingStt(true);
    try {
      const formData = new FormData();
      formData.append("provider", provider);
      formData.append("file", new File(recordingUri));

      const response = await authFetch("/api/voice-lab/stt", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        throw await createVoiceLabHttpFailure(
          response,
          `Request failed with status ${response.status}`,
        );
      }

      const result = (await response.json()) as { text?: string };
      if (sttRequestRef.current === controller && !controller.signal.aborted) {
        setTranscript(result?.text || "No speech was detected.");
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        reportMobileActionFailure(error, {
          operation: "voice_lab.transcription.run",
        });
        void showNativeAlert(getTranscriptionFailureFeedback(error, "voice"));
      }
    } finally {
      if (sttRequestRef.current === controller) {
        sttRequestRef.current = null;
        setLoadingStt(false);
      }
    }
  };

  const startConversationLoopRecording = async () => {
    ttsGenerationRef.current += 1;
    ttsRequestRef.current?.abort();
    ttsRequestRef.current = null;
    await cleanupPlayback();
    setLoopLogs([]);
    setLlmOutput("");
    setLoopStatus("idle");

    if (await startRecording()) {
      setLoopStatus("recording");
      appendLoopLog("Recording started.");
    }
  };

  const stopConversationLoopRecording = async () => {
    if (await stopRecording()) {
      setLoopStatus("captured");
      appendLoopLog("Audio capture ready.");
    }
  };

  const runConversationLoop = async (
    sttProvider: Provider = loopSttProvider,
  ) => {
    if (!recordingUri || !recordingMimeType || loopRunning) {
      return;
    }

    const generation = ttsGenerationRef.current + 1;
    ttsGenerationRef.current = generation;
    ttsRequestRef.current?.abort();
    const controller = new AbortController();
    ttsRequestRef.current = controller;
    setLoopRunning(true);
    setLlmOutput("");

    const isCurrent = () =>
      ttsGenerationRef.current === generation &&
      ttsRequestRef.current === controller &&
      !controller.signal.aborted;

    try {
      setLoopStatus("transcribing");
      appendLoopLog("Converting speech to text.");
      const sttForm = new FormData();
      sttForm.append("provider", sttProvider);
      sttForm.append("file", new File(recordingUri));
      const sttResponse = await authFetch("/api/voice-lab/stt", {
        method: "POST",
        body: sttForm,
        signal: controller.signal,
      });
      if (!sttResponse.ok) {
        throw await createVoiceLabHttpFailure(
          sttResponse,
          `STT failed (${sttResponse.status})`,
        );
      }
      const sttResult = (await sttResponse.json()) as { text?: string };
      if (!isCurrent()) return;
      const userText = sttResult.text?.trim() ?? "";
      if (!userText) {
        throw new Error("No speech was detected.");
      }
      setTranscript(userText);
      appendLoopLog("Transcription ready.");

      setLoopStatus("thinking");
      appendLoopLog("Preparing an assistant reply.");
      const llmForm = new FormData();
      llmForm.append("text", userText);
      const llmResponse = await authFetch("/api/voice-lab/llm", {
        method: "POST",
        body: llmForm,
        signal: controller.signal,
      });
      if (!llmResponse.ok) {
        throw await createVoiceLabHttpFailure(
          llmResponse,
          `LLM failed (${llmResponse.status})`,
        );
      }
      const llmResult = (await llmResponse.json()) as { text?: string };
      if (!isCurrent()) return;
      const reply = llmResult.text?.trim() ?? "";
      if (!reply) {
        throw new Error("The LLM returned an empty response.");
      }
      setLlmOutput(reply);
      appendLoopLog("Assistant reply ready.");

      setLoopStatus("synthesizing");
      appendLoopLog("Preparing speech audio.");
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
      });
      const sound = await playAuthenticatedTts(
        reply,
        playbackSoundRef.current,
        {},
        controller.signal,
      );
      if (!isCurrent()) {
        await stopTtsPlayback(sound);
        return;
      }
      playbackSoundRef.current = sound;
      setLoopStatus("playing");
      appendLoopLog("Playing the assistant reply.");
    } catch (error) {
      if (controller.signal.aborted || !isCurrent()) return;
      const message = getMobileActionFailureFeedback(
        error,
        {
          title: "Voice turn not completed",
          message: "The voice turn couldn't continue. Try again.",
        },
        { operation: "voice_lab.conversation_turn.run" },
      ).message;
      if (!isCurrent()) return;
      setLoopStatus("error");
      appendLoopLog(message);
    } finally {
      if (ttsRequestRef.current === controller) {
        ttsRequestRef.current = null;
      }
      if (ttsGenerationRef.current === generation) {
        setLoopRunning(false);
      }
    }
  };

  const toggleLiveProbe = async () => {
    if (liveSocketRef.current) {
      appendLiveLog("Connection closed.");
      disconnectLiveProbe();
      return;
    }

    try {
      setLiveStatus("connecting");
      const token = await authService.getAccessToken();
      const baseUrl = getApiBaseUrl() || "http://localhost:8000";
      const socketUrl = new URL(
        createBackendResolver(baseUrl).resolveWsUrl(
          `/api/voice-lab/live/${provider}`,
        ),
      );
      if (token) {
        socketUrl.searchParams.set("token", token);
      }

      const socket = new WebSocket(socketUrl.toString());
      liveSocketRef.current = socket;

      socket.onopen = () => {
        setLiveStatus("connected");
        appendLiveLog("Secure connection established.");
        socket.send(`mobile-lab-ping:${provider}`);
      };

      socket.onmessage = () => {
        appendLiveLog("Received a live service response.");
      };

      socket.onerror = () => {
        setLiveStatus("error");
        appendLiveLog(
          "The live connection was interrupted. Reconnect to try again.",
        );
      };

      socket.onclose = () => {
        liveSocketRef.current = null;
        setLiveStatus("offline");
        appendLiveLog("Connection closed.");
      };
    } catch (error) {
      setLiveStatus("error");
      appendLiveLog(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Live connection unavailable",
            message:
              "We couldn't connect to the live voice service. Try again.",
          },
          { operation: "voice_lab.live.connect" },
        ).message,
      );
    }
  };

  const sendLivePing = () => {
    if (
      !liveSocketRef.current ||
      liveSocketRef.current.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    const message = `ping:${provider}:${Date.now()}`;
    liveSocketRef.current.send(message);
    appendLiveLog("Connection check sent.");
  };

  const resetDiagnosticSession = () => {
    ttsGenerationRef.current += 1;
    sttRequestRef.current?.abort();
    sttRequestRef.current = null;
    ttsRequestRef.current?.abort();
    ttsRequestRef.current = null;
    setLoadingStt(false);
    setLoadingTts(false);
    setLoopRunning(false);
    void cleanupPlayback();
    void cleanupRecording();
    disconnectLiveProbe();
    setRecordingState("idle");
    setRecordingUri(null);
    setRecordingMimeType(null);
    setTranscript("");
    setLlmOutput("");
    setLoopStatus("idle");
    setLoopLogs([]);
    setLiveLogs([]);
  };

  const selectLabTab = (nextTab: VoiceLabTab) => {
    if (nextTab === activeTab || activeRealtimePanel) {
      return;
    }

    resetDiagnosticSession();
    setActiveTab(nextTab);
  };

  const selectDeepgramSubTab = (nextTab: DeepgramSubTab) => {
    if (nextTab === deepgramSubTab || activeRealtimePanel) {
      return;
    }

    resetDiagnosticSession();
    setDeepgramSubTab(nextTab);
  };

  const previewModels = availableModels.slice(0, 3);
  const providerLabel = PROVIDER_LABELS[provider];
  const diagnosticsBusy =
    activeRealtimePanel != null ||
    loopRunning ||
    recordingState === "recording";

  const renderProviderOverview = () => (
    <View style={themedStyles.labCard} testID="voice-lab-provider-overview">
      <View style={themedStyles.cardHeadingRow}>
        <Zap size={17} color={getProviderAccent(provider, colors)} />
        <Text style={themedStyles.cardHeading}>{providerLabel}</Text>
        <Text style={themedStyles.cardBadge}>
          {isLoading ? "LOADING" : configFailure ? "UNAVAILABLE" : "READY"}
        </Text>
      </View>
      <Text style={themedStyles.cardCopy}>
        Available voices: {availableVoices.length || 0} · Available models:{" "}
        {availableModels.length || 0}
      </Text>
      <Text style={themedStyles.cardCopy}>
        Default voice: {getVoiceLabel(availableVoices[0])}
      </Text>
      {previewModels.length > 0 ? (
        <Text style={themedStyles.cardMuted}>
          Example models: {previewModels.join(", ")}
        </Text>
      ) : null}
    </View>
  );

  const renderRequestTtsCheck = () => {
    const disabled = loadingTts || diagnosticsBusy;
    return (
      <View style={themedStyles.labCard} testID="voice-lab-request-tts">
        <View style={themedStyles.cardHeadingRow}>
          <Volume2 size={17} color={colors.action.primaryBg} />
          <Text style={themedStyles.cardHeading}>Speech Playback Check</Text>
        </View>
        <Text style={themedStyles.cardMuted}>
          Uses the currently configured speech service and default voice.
        </Text>
        <TextInput
          accessibilityLabel="Text to speak"
          multiline
          onChangeText={(value) => {
            setTtsText(value);
            if (ttsValidationMessage) setTtsValidationMessage("");
          }}
          placeholder="Enter text"
          placeholderTextColor={colors.text.muted}
          style={themedStyles.textInput}
          value={ttsText}
        />
        {ttsValidationMessage ? (
          <Text
            accessibilityLiveRegion="polite"
            style={themedStyles.errorText}
            testID="voice-lab-tts-validation"
          >
            {ttsValidationMessage}
          </Text>
        ) : null}
        <TouchableOpacity
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => void handleTtsTest()}
          style={[
            themedStyles.primaryButton,
            disabled && themedStyles.disabledControl,
          ]}
        >
          {loadingTts ? (
            <ActivityIndicator size="small" color={colors.text.inverse} />
          ) : (
            <Text style={themedStyles.primaryButtonText}>
              Generate and play audio
            </Text>
          )}
        </TouchableOpacity>
      </View>
    );
  };

  const renderSttCheck = () => {
    const recording = recordingState === "recording";
    const recordDisabled =
      activeRealtimePanel != null || loopRunning || loadingStt;
    const transcribeDisabled =
      loadingStt ||
      recordingState !== "captured" ||
      activeRealtimePanel != null;
    return (
      <View style={themedStyles.labCard} testID="voice-lab-stt-check">
        <View style={themedStyles.cardHeadingRow}>
          <Mic size={17} color={getProviderAccent(provider, colors)} />
          <Text style={themedStyles.cardHeading}>Recorded Speech</Text>
          <Text style={themedStyles.cardBadge}>{providerLabel}</Text>
        </View>
        <Text style={themedStyles.cardMuted}>
          Record a short audio sample, then transcribe it with the selected
          speech service.
        </Text>
        <View style={themedStyles.buttonRow}>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={recordDisabled}
            onPress={() =>
              void (recording ? stopRecording() : startRecording())
            }
            style={[
              themedStyles.secondaryButton,
              recording && themedStyles.dangerButton,
              recordDisabled && themedStyles.disabledControl,
            ]}
          >
            <Text
              style={[
                themedStyles.secondaryButtonText,
                recording && themedStyles.dangerButtonText,
              ]}
            >
              {recording
                ? "Stop recording"
                : recordingState === "captured"
                  ? "Record again"
                  : "Start microphone"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={transcribeDisabled}
            onPress={() => void handleTranscribe()}
            style={[
              themedStyles.primaryButton,
              themedStyles.flexButton,
              transcribeDisabled && themedStyles.disabledControl,
            ]}
          >
            {loadingStt ? (
              <ActivityIndicator size="small" color={colors.text.inverse} />
            ) : (
              <Text style={themedStyles.primaryButtonText}>Transcribe</Text>
            )}
          </TouchableOpacity>
        </View>
        <Text style={themedStyles.fieldLabel}>Transcription result</Text>
        <View style={themedStyles.resultBox}>
          <Text
            style={
              transcript
                ? themedStyles.resultText
                : themedStyles.emptyResultText
            }
          >
            {transcript || "No transcription yet…"}
          </Text>
        </View>
      </View>
    );
  };

  const renderConnectivityCheck = () => {
    const connected = liveSocketRef.current != null;
    return (
      <View style={themedStyles.labCard} testID="voice-lab-connectivity-check">
        <View style={themedStyles.cardHeadingRow}>
          <Radio size={17} color={getProviderAccent(provider, colors)} />
          <Text style={themedStyles.cardHeading}>Live Connection</Text>
          <Text style={themedStyles.cardBadge}>{liveStatus.toUpperCase()}</Text>
        </View>
        <Text style={themedStyles.cardMuted}>
          Check whether the {providerLabel} live voice service can connect.
        </Text>
        <View style={themedStyles.buttonRow}>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={diagnosticsBusy}
            onPress={() => void toggleLiveProbe()}
            style={[
              connected
                ? themedStyles.dangerButton
                : themedStyles.primaryButton,
              themedStyles.flexButton,
              diagnosticsBusy && themedStyles.disabledControl,
            ]}
          >
            <Text
              style={
                connected
                  ? themedStyles.dangerButtonText
                  : themedStyles.primaryButtonText
              }
            >
              {connected ? "Disconnect" : "Connect"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={!connected}
            onPress={sendLivePing}
            style={[
              themedStyles.secondaryButton,
              !connected && themedStyles.disabledControl,
            ]}
          >
            <Send size={14} color={colors.text.primary} />
            <Text style={themedStyles.secondaryButtonText}>Send test</Text>
          </TouchableOpacity>
        </View>
        <View style={themedStyles.logBox}>
          {liveLogs.length ? (
            liveLogs.map((line, index) => (
              <Text key={`${index}-${line}`} style={themedStyles.logText}>
                {line}
              </Text>
            ))
          ) : (
            <Text style={themedStyles.emptyResultText}>
              No connection events yet…
            </Text>
          )}
        </View>
      </View>
    );
  };

  const renderConversationLoop = (fixedProvider?: Provider) => {
    const recording = recordingState === "recording";
    const selectedProvider = fixedProvider ?? loopSttProvider;
    const recordDisabled = loopRunning || activeRealtimePanel != null;
    const runDisabled =
      recordingState !== "captured" ||
      loopRunning ||
      activeRealtimePanel != null;
    return (
      <View style={themedStyles.labCard} testID="voice-lab-conversation-loop">
        <View style={themedStyles.cardHeadingRow}>
          <Bot size={18} color={colors.action.primaryBg} />
          <View style={themedStyles.cardHeadingCopy}>
            <Text style={themedStyles.cardHeading}>
              Voice Conversation Test
            </Text>
            <Text style={themedStyles.cardMuted}>
              Listen → prepare reply → speak
            </Text>
          </View>
          <Text style={themedStyles.cardBadge}>{loopStatus.toUpperCase()}</Text>
        </View>

        <Text style={themedStyles.fieldLabel}>Transcription service</Text>
        {fixedProvider ? (
          <View style={themedStyles.fixedProviderRow}>
            <Zap size={14} color={getProviderAccent(fixedProvider, colors)} />
            <Text style={themedStyles.fixedProviderText}>
              {PROVIDER_LABELS[fixedProvider]}
            </Text>
          </View>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={themedStyles.providerChipRow}
          >
            {availableProviders.map((item) => {
              const selected = item === loopSttProvider;
              return (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityState={{ selected, disabled: diagnosticsBusy }}
                  disabled={diagnosticsBusy}
                  key={item}
                  onPress={() => setLoopSttProvider(item)}
                  style={[
                    themedStyles.providerChip,
                    selected && themedStyles.providerChipSelected,
                  ]}
                >
                  <Text
                    style={[
                      themedStyles.providerChipText,
                      selected && themedStyles.providerChipTextSelected,
                    ]}
                  >
                    {item}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}

        <View style={themedStyles.buttonRow}>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={recordDisabled}
            onPress={() =>
              void (recording
                ? stopConversationLoopRecording()
                : startConversationLoopRecording())
            }
            style={[
              themedStyles.secondaryButton,
              themedStyles.flexButton,
              recording && themedStyles.dangerButton,
              recordDisabled && themedStyles.disabledControl,
            ]}
            testID="voice-lab-loop-record"
          >
            <Text
              style={[
                themedStyles.secondaryButtonText,
                recording && themedStyles.dangerButtonText,
              ]}
            >
              {recording
                ? "Stop recording"
                : recordingState === "captured"
                  ? "Record again"
                  : "Start microphone"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={runDisabled}
            onPress={() => void runConversationLoop(selectedProvider)}
            style={[
              themedStyles.primaryButton,
              themedStyles.flexButton,
              runDisabled && themedStyles.disabledControl,
            ]}
            testID="voice-lab-loop-run"
          >
            {loopRunning ? (
              <ActivityIndicator size="small" color={colors.text.inverse} />
            ) : (
              <Text style={themedStyles.primaryButtonText}>
                Run captured turn
              </Text>
            )}
          </TouchableOpacity>
        </View>

        <View style={themedStyles.loopResults}>
          <View style={themedStyles.loopResultColumn}>
            <Text style={themedStyles.fieldLabel}>What you said</Text>
            <View style={themedStyles.resultBox}>
              <Text
                style={
                  transcript
                    ? themedStyles.resultText
                    : themedStyles.emptyResultText
                }
              >
                {transcript || "Waiting for a captured turn…"}
              </Text>
            </View>
          </View>
          <View style={themedStyles.loopResultColumn}>
            <Text style={themedStyles.fieldLabel}>Assistant response</Text>
            <View style={themedStyles.resultBox}>
              <Text
                style={
                  llmOutput
                    ? themedStyles.resultText
                    : themedStyles.emptyResultText
                }
              >
                {llmOutput || "No response yet…"}
              </Text>
            </View>
          </View>
        </View>

        <Text style={themedStyles.fieldLabel}>Session progress</Text>
        <View style={themedStyles.logBox}>
          {loopLogs.length ? (
            loopLogs.map((line, index) => (
              <Text key={`${index}-${line}`} style={themedStyles.logText}>
                {line}
              </Text>
            ))
          ) : (
            <Text style={themedStyles.emptyResultText}>
              Record a turn to begin.
            </Text>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View
        className="h-14 flex-row items-center justify-between px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft color={colors.text.primary} size={24} />
        </TouchableOpacity>
        <View className="flex-row items-center">
          <Beaker size={16} color={colors.text.primary} />
          <Text className="text-text-primary font-bold ml-2 text-base">
            Voice Lab
          </Text>
        </View>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Reload voice service options"
          accessibilityState={{ busy: isFetching, disabled: isFetching }}
          onPress={() => void refetch()}
          disabled={isFetching}
          className="w-9 h-9 rounded-full items-center justify-center bg-surface-canvas border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          {isFetching ? (
            <ActivityIndicator size="small" color={colors.text.primary} />
          ) : (
            <RefreshCw color={colors.text.primary} size={16} />
          )}
        </TouchableOpacity>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={themedStyles.pageContent}
      >
        <View style={themedStyles.hero}>
          <View style={themedStyles.heroIcon}>
            <Beaker size={22} color={colors.text.inverse} />
          </View>
          <View style={themedStyles.heroCopy}>
            <Text style={themedStyles.heroTitle}>Voice Service Lab</Text>
            <Text style={themedStyles.heroSubtitle}>
              Test transcription, speech playback, live audio, and complete
              voice conversations.
            </Text>
          </View>
        </View>

        {configFailure ? (
          <View accessibilityRole="alert" style={themedStyles.infoNotice}>
            <Info size={16} color={colors.status.warning} />
            <View style={themedStyles.heroCopy}>
              <Text style={themedStyles.infoNoticeText}>
                Voice service options couldn't be loaded. Existing options are
                still available to try.
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ busy: isFetching, disabled: isFetching }}
                disabled={isFetching}
                onPress={() => void refetch()}
                style={themedStyles.secondaryButton}
              >
                <Text style={themedStyles.secondaryButtonText}>Try Again</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        <View style={themedStyles.tabRailShell}>
          <ScrollView
            accessibilityRole="tablist"
            contentContainerStyle={themedStyles.tabRail}
            horizontal
            showsHorizontalScrollIndicator={false}
          >
            <VoiceLabTabButton
              activeTab={activeTab}
              disabled={activeRealtimePanel != null}
              id="loop"
              label="Conversation Flow"
              onSelect={selectLabTab}
            />
            <VoiceLabTabButton
              activeTab={activeTab}
              disabled={activeRealtimePanel != null}
              id="google"
              label="Google Gemini"
              onSelect={selectLabTab}
            />
            <VoiceLabTabButton
              activeTab={activeTab}
              disabled={activeRealtimePanel != null}
              id="deepgram"
              label="Deepgram"
              onSelect={selectLabTab}
            />
            <VoiceLabTabButton
              activeTab={activeTab}
              disabled={activeRealtimePanel != null}
              id="elevenlabs"
              label="ElevenLabs"
              onSelect={selectLabTab}
            />
            <VoiceLabTabButton
              activeTab={activeTab}
              disabled={activeRealtimePanel != null}
              id="dashscope"
              label="Dashscope"
              onSelect={selectLabTab}
            />
          </ScrollView>
        </View>

        <View style={themedStyles.contentSurface}>
          {activeTab === "loop" ? (
            <>
              <LabSectionHeader icon="loop" title="Conversation Flow" />
              {renderConversationLoop()}

              <LabSectionHeader icon="live" title="Interactive Speech" />
              <MobileInteractiveTTSPanel
                disabled={loopRunning || recordingState === "recording"}
                onConnectionStateChange={handleInteractiveStateChange}
              />

              <LabSectionHeader icon="tts" title="Generate Speech" />
              {renderRequestTtsCheck()}
            </>
          ) : null}

          {activeTab === "google" ? (
            <>
              <LabSectionHeader icon="stt" title="Transcribe Recorded Speech" />
              {renderSttCheck()}

              <LabSectionHeader icon="live" title="Live Conversation" />
              <MobileRealtimeConversationPanel
                caption="Speak naturally, hear replies, and interrupt at any time"
                disabled={recordingState === "recording"}
                onConnectionStateChange={handleConversationStateChange}
                showAudioEngineSelector
                title="Live Conversation"
              />
            </>
          ) : null}

          {activeTab === "deepgram" ? (
            <>
              <View style={themedStyles.subTabRail}>
                {(
                  [
                    ["live", "🎙️ Live Transcription"],
                    ["agent", "🤖 Live Conversation"],
                    ["tools", "🛠️ More Tools"],
                  ] as const
                ).map(([id, label]) => {
                  const selected = deepgramSubTab === id;
                  const locked = activeRealtimePanel != null && !selected;
                  return (
                    <TouchableOpacity
                      accessibilityRole="tab"
                      accessibilityState={{ disabled: locked, selected }}
                      disabled={locked}
                      key={id}
                      onPress={() => selectDeepgramSubTab(id)}
                      style={[
                        themedStyles.subTab,
                        selected && themedStyles.subTabActive,
                        locked && themedStyles.disabledControl,
                      ]}
                      testID={`voice-lab-deepgram-${id}`}
                    >
                      <Text
                        style={[
                          themedStyles.subTabText,
                          selected && themedStyles.subTabTextActive,
                        ]}
                      >
                        {label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {deepgramSubTab === "live" ? (
                <>
                  <LabSectionHeader
                    icon="stt"
                    title="Real-time Transcription"
                  />
                  {renderProviderOverview()}
                  {renderSttCheck()}
                  {renderConnectivityCheck()}
                </>
              ) : null}

              {deepgramSubTab === "agent" ? (
                <>
                  <LabSectionHeader
                    icon="loop"
                    title="Live Voice Conversation"
                  />
                  {renderConversationLoop("deepgram")}
                  <View style={themedStyles.infoNotice}>
                    <Info size={16} color={colors.status.warning} />
                    <Text style={themedStyles.infoNoticeText}>
                      The app combines Deepgram transcription with the shared
                      assistant and speech service for each voice turn.
                    </Text>
                  </View>
                </>
              ) : null}

              {deepgramSubTab === "tools" ? (
                <>
                  <LabSectionHeader
                    icon="tts"
                    title="Additional Speech Tools"
                  />
                  {renderProviderOverview()}
                  <Text style={themedStyles.toolLabel}>
                    Transcribe Recording
                  </Text>
                  {renderSttCheck()}
                  <Text style={themedStyles.toolLabel}>Streaming Speech</Text>
                  <MobileInteractiveTTSPanel
                    disabled={recordingState === "recording"}
                    onConnectionStateChange={handleInteractiveStateChange}
                  />
                </>
              ) : null}
            </>
          ) : null}

          {activeTab === "elevenlabs" ? (
            <>
              {renderProviderOverview()}
              <LabSectionHeader icon="loop" title="Live Voice Conversation" />
              {renderConversationLoop("elevenlabs")}

              <LabSectionHeader icon="live" title="Live Transcription" />
              {renderConnectivityCheck()}

              <LabSectionHeader
                icon="stt"
                title="Transcribe Recording (Scribe v1)"
              />
              {renderSttCheck()}
            </>
          ) : null}

          {activeTab === "dashscope" ? (
            <>
              {renderProviderOverview()}
              <LabSectionHeader
                icon="stt"
                title="Transcribe Recording (Qwen3)"
              />
              {renderSttCheck()}
              <View style={themedStyles.infoNotice}>
                <Info size={16} color={colors.status.warning} />
                <Text style={themedStyles.infoNoticeText}>
                  This check uses the Qwen3 voice models configured for this
                  server. Account credentials remain protected.
                </Text>
              </View>
            </>
          ) : null}

          {activeRealtimePanel ? (
            <Text style={themedStyles.audioOwnershipNotice}>
              Voice service tabs stay locked while a live session uses the
              microphone or speaker.
            </Text>
          ) : null}
        </View>

        <View style={themedStyles.configFooter}>
          <Info size={14} color={colors.text.muted} />
          <Text style={themedStyles.configFooterText}>
            Available voice services:{" "}
            {isLoading
              ? "loading…"
              : configFailure
                ? "couldn't be refreshed"
                : availableProviders
                    .map((item) => PROVIDER_LABELS[item])
                    .join(", ")}
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function VoiceLabTabButton({
  activeTab,
  disabled,
  id,
  label,
  onSelect,
}: {
  activeTab: VoiceLabTab;
  disabled: boolean;
  id: VoiceLabTab;
  label: string;
  onSelect: (tab: VoiceLabTab) => void;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const active = activeTab === id;
  const locked = disabled && !active;
  const color = active ? colors.action.primaryBg : colors.text.muted;

  return (
    <TouchableOpacity
      accessibilityRole="tab"
      accessibilityState={{ disabled: locked, selected: active }}
      disabled={locked}
      onPress={() => onSelect(id)}
      style={[
        themedStyles.vendorTab,
        active && themedStyles.vendorTabActive,
        locked && themedStyles.disabledControl,
      ]}
      testID={`voice-lab-tab-${id}`}
    >
      {id === "loop" ? <RefreshCw color={color} size={16} /> : null}
      {id === "google" ? <Globe2 color={color} size={16} /> : null}
      {id === "deepgram" ? <Zap color={color} size={16} /> : null}
      {id === "elevenlabs" ? <Volume2 color={color} size={16} /> : null}
      {id === "dashscope" ? <Cloud color={color} size={16} /> : null}
      <Text
        style={[
          themedStyles.vendorTabText,
          active && themedStyles.vendorTabTextActive,
        ]}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function LabSectionHeader({
  icon,
  title,
}: {
  icon: "live" | "loop" | "stt" | "tts";
  title: string;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.sectionHeader}>
      {icon === "loop" ? (
        <RefreshCw color={colors.action.primaryBg} size={19} />
      ) : null}
      {icon === "live" ? (
        <Radio color={colors.action.primaryBg} size={19} />
      ) : null}
      {icon === "stt" ? (
        <Mic color={colors.action.primaryBg} size={19} />
      ) : null}
      {icon === "tts" ? (
        <Volume2 color={colors.action.primaryBg} size={19} />
      ) : null}
      <Text style={themedStyles.sectionHeaderText}>{title}</Text>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  pageContent: {
    padding: 16,
    paddingBottom: 120,
  },
  hero: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
    marginBottom: 18,
  },
  heroIcon: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 10,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  heroCopy: { flex: 1 },
  heroTitle: {
    color: colors.text.primary,
    fontSize: 24,
    fontWeight: "700",
    lineHeight: 30,
  },
  heroSubtitle: {
    color: colors.text.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 4,
  },
  tabRailShell: {
    backgroundColor: colors.surface.card,
    borderBottomColor: colors.border.default,
    borderBottomWidth: 1,
    borderTopColor: colors.border.default,
    borderTopWidth: 1,
    marginBottom: 16,
  },
  tabRail: { minWidth: "100%" },
  vendorTab: {
    alignItems: "center",
    borderBottomColor: "transparent",
    borderBottomWidth: 2,
    flexDirection: "row",
    gap: 7,
    minHeight: 50,
    paddingHorizontal: 16,
  },
  vendorTabActive: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.06),
    borderBottomColor: colors.action.primaryBg,
  },
  vendorTabText: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  vendorTabTextActive: { color: colors.action.primaryBg },
  contentSurface: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
  },
  subTabRail: {
    alignSelf: "center",
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    marginBottom: 4,
    padding: 4,
  },
  subTab: {
    alignItems: "center",
    borderRadius: 8,
    justifyContent: "center",
    minHeight: 38,
    paddingHorizontal: 10,
  },
  subTabActive: { backgroundColor: colors.action.primaryBg },
  subTabText: {
    color: colors.text.secondary,
    fontSize: 8,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  subTabTextActive: { color: colors.text.inverse },
  sectionHeader: {
    alignItems: "center",
    borderBottomColor: colors.border.default,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 9,
    marginBottom: 12,
    marginTop: 16,
    paddingBottom: 9,
  },
  sectionHeaderText: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 17,
    fontWeight: "700",
  },
  labCard: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 14,
    padding: 14,
  },
  cardHeadingRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginBottom: 10,
  },
  cardHeadingCopy: { flex: 1 },
  cardHeading: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
  },
  cardBadge: {
    color: colors.text.muted,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  cardCopy: {
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  cardMuted: {
    color: colors.text.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 3,
  },
  fieldLabel: {
    color: colors.text.muted,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.5,
    marginBottom: 7,
    marginTop: 8,
    textTransform: "uppercase",
  },
  textInput: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 9,
    borderWidth: 1,
    color: colors.text.primary,
    fontSize: 13,
    marginBottom: 10,
    marginTop: 11,
    minHeight: 82,
    padding: 11,
    textAlignVertical: "top",
  },
  buttonRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 11,
  },
  flexButton: { flex: 1 },
  primaryButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  primaryButtonText: {
    color: colors.text.inverse,
    fontSize: 10,
    fontWeight: "700",
    textAlign: "center",
    textTransform: "uppercase",
  },
  secondaryButton: {
    alignItems: "center",
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  secondaryButtonText: {
    color: colors.text.primary,
    fontSize: 10,
    fontWeight: "700",
    textAlign: "center",
    textTransform: "uppercase",
  },
  dangerButton: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.status.errorRgb, 0.08),
    borderColor: rgbaToken(colors.status.errorRgb, 0.45),
    borderRadius: 9,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  dangerButtonText: {
    color: colors.status.error,
    fontSize: 10,
    fontWeight: "700",
    textAlign: "center",
    textTransform: "uppercase",
  },
  disabledControl: { opacity: 0.42 },
  providerChipRow: { gap: 8, paddingBottom: 2 },
  providerChip: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  providerChipSelected: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
    borderColor: colors.action.primaryBg,
  },
  providerChipText: {
    color: colors.text.muted,
    fontSize: 9,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  providerChipTextSelected: { color: colors.action.primaryBg },
  fixedProviderRow: {
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    gap: 7,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  fixedProviderText: {
    color: colors.text.primary,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  toolLabel: {
    color: colors.action.primaryBg,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.7,
    marginBottom: 8,
    marginTop: 8,
    textTransform: "uppercase",
  },
  loopResults: { gap: 9, marginTop: 5 },
  loopResultColumn: { flex: 1 },
  resultBox: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 9,
    borderWidth: 1,
    minHeight: 76,
    padding: 11,
  },
  resultText: {
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
  },
  emptyResultText: {
    color: colors.text.muted,
    fontSize: 11,
    lineHeight: 17,
  },
  logBox: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 9,
    borderWidth: 1,
    minHeight: 78,
    padding: 10,
  },
  logText: {
    color: colors.text.secondary,
    fontFamily: "monospace",
    fontSize: 9,
    lineHeight: 15,
  },
  errorText: {
    color: colors.status.error,
    fontSize: 11,
    marginBottom: 9,
  },
  infoNotice: {
    alignItems: "flex-start",
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.08),
    borderColor: rgbaToken(colors.status.warningRgb, 0.35),
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    marginTop: 12,
    padding: 12,
  },
  infoNoticeText: {
    color: colors.text.secondary,
    flex: 1,
    fontSize: 11,
    lineHeight: 17,
  },
  audioOwnershipNotice: {
    color: colors.status.warning,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 12,
  },
  configFooter: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
    marginTop: 14,
    opacity: 0.72,
    paddingHorizontal: 4,
  },
  configFooterText: {
    color: colors.text.muted,
    flex: 1,
    fontSize: 10,
    lineHeight: 15,
    textTransform: "uppercase",
  },
}));
