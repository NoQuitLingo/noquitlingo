import { useEffect, useMemo, useRef, useState } from "react";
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
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioRecorder,
  type AudioStatus,
} from "expo-audio";
import {
  authFetch,
  authService,
  apiGet,
  type ApiError,
} from "@lumoralingo/api";
import { createBackendResolver } from "@lumoralingo/shared";
import {
  cacheDirectory,
  deleteAsync,
  EncodingType,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { Buffer } from "buffer";
import {
  ChevronLeft,
  Beaker,
  Mic,
  Volume2,
  Bot,
  Radio,
  RefreshCw,
  Send,
  Zap,
} from "lucide-react-native";
import { getApiBaseUrl } from "../src/lib/platform-init";
import { mobileRoutes } from "../src/navigation/routes";
import {
  createMobileAudioRecorder,
  MOBILE_VOICE_RECORDING_OPTIONS,
} from "../src/utils/mobileAudio";
import { nativeWindFallbacks } from "../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../src/styles/surfaces";
import { colorTokens, rgbaToken } from "../src/styles/tokens";
import { showNativeAlert } from "../src/components/ui/nativeDialog";

type Provider = "google" | "deepgram" | "elevenlabs" | "dashscope";
type VoiceOption = string | { id: string; name: string };

interface VoiceLabProviderConfig {
  voices?: VoiceOption[];
  models?: string[];
  [key: string]: unknown;
}

type VoiceLabConfig = Partial<Record<Provider, VoiceLabProviderConfig>>;

const SUPPORTED_PROVIDERS: Provider[] = [
  "google",
  "deepgram",
  "elevenlabs",
  "dashscope",
];

function getVoiceId(voice: VoiceOption | undefined): string {
  if (!voice) {
    return "default";
  }
  return typeof voice === "string" ? voice : voice.id;
}

function getVoiceLabel(voice: VoiceOption | undefined): string {
  if (!voice) {
    return "default";
  }
  return typeof voice === "string" ? voice : voice.name;
}

function getProviderAccent(provider: Provider): string {
  if (provider === "deepgram") return colorTokens.action.infoBg;
  if (provider === "google") return colorTokens.status.info;
  if (provider === "elevenlabs") return colorTokens.status.warning;
  return colorTokens.status.success;
}

export default function VoiceLabRoute() {
  const router = useRouter();
  const [provider, setProvider] = useState<Provider>("google");
  const [ttsText, setTtsText] = useState("Hello, this is a TTS test.");
  const [ttsVoiceId, setTtsVoiceId] = useState("default");
  const [ttsModel, setTtsModel] = useState("default");
  const [ttsValidationMessage, setTtsValidationMessage] = useState("");
  const [llmInput, setLlmInput] = useState("Give me a short speaking tip.");
  const [llmOutput, setLlmOutput] = useState("");
  const [loadingTts, setLoadingTts] = useState(false);
  const [loadingLlm, setLoadingLlm] = useState(false);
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

  const recordingRef = useRef<AudioRecorder | null>(null);
  const playbackSoundRef = useRef<AudioPlayer | null>(null);
  const playbackStatusSubscriptionRef = useRef<{ remove: () => void } | null>(
    null,
  );
  const playbackPathRef = useRef<string | null>(null);
  const liveSocketRef = useRef<WebSocket | null>(null);

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["voice-lab", "config"],
    queryFn: () => apiGet("/api/voice-lab/config") as Promise<VoiceLabConfig>,
  });

  const availableProviders = useMemo(() => {
    const keys = Object.keys(data || {}).filter((key): key is Provider =>
      SUPPORTED_PROVIDERS.includes(key as Provider),
    );
    return keys.length > 0 ? keys : SUPPORTED_PROVIDERS;
  }, [data]);

  const providerConfig = data?.[provider] ?? {};
  const availableVoices = providerConfig.voices ?? [];
  const availableModels = providerConfig.models ?? [];
  const accentColor = getProviderAccent(provider);

  useEffect(() => {
    const defaultVoice = getVoiceId(availableVoices[0]);
    const defaultModel = availableModels[0] || "default";
    setTtsVoiceId(defaultVoice);
    setTtsModel(defaultModel);
  }, [provider, data, availableModels, availableVoices]);

  useEffect(() => {
    return () => {
      void cleanupPlayback();
      void cleanupRecording();
      disconnectLiveProbe();
    };
  }, []);

  const appendLiveLog = (message: string) => {
    const timestamp = new Date().toLocaleTimeString();
    setLiveLogs((prev) => [...prev, `[${timestamp}] ${message}`].slice(-20));
  };

  const cleanupRecording = async () => {
    if (!recordingRef.current) {
      return;
    }
    try {
      await recordingRef.current.stop();
    } catch {
      // Ignore teardown errors when the recorder is already stopped.
    }
    recordingRef.current = null;
  };

  const cleanupPlayback = async () => {
    if (playbackSoundRef.current) {
      try {
        playbackStatusSubscriptionRef.current?.remove();
        playbackStatusSubscriptionRef.current = null;
        playbackSoundRef.current.pause();
        playbackSoundRef.current.remove();
      } catch {
        // Ignore teardown errors from already-unloaded sounds.
      }
      playbackSoundRef.current = null;
    }

    if (playbackPathRef.current) {
      await deleteAsync(playbackPathRef.current, { idempotent: true }).catch(
        () => {
          // Ignore temp-file cleanup failures.
        },
      );
      playbackPathRef.current = null;
    }
  };

  const disconnectLiveProbe = () => {
    const socket = liveSocketRef.current;
    if (!socket) {
      return;
    }
    liveSocketRef.current = null;
    socket.close();
    setLiveStatus("offline");
  };

  const getErrorMessage = async (error: unknown): Promise<string> => {
    if (error instanceof Error && error.message) {
      return error.message;
    }

    const apiError = error as ApiError | undefined;
    if (apiError?.response) {
      try {
        const payload = await apiError.response.json();
        if (payload?.detail) {
          return payload.detail;
        }
      } catch {
        // Ignore parse failures and fall back to generic copy.
      }
    }

    return "Request failed.";
  };

  const handleTtsTest = async () => {
    if (!ttsText.trim()) {
      setTtsValidationMessage("Enter some text for the TTS check.");
      return;
    }

    setTtsValidationMessage("");
    setLoadingTts(true);
    try {
      await setAudioModeAsync({
        playsInSilentMode: true,
        shouldPlayInBackground: false,
      });
      await cleanupPlayback();

      const formData = new FormData();
      formData.append("provider", provider);
      formData.append("text", ttsText.trim());
      formData.append("voice_id", ttsVoiceId || "default");
      formData.append("model", ttsModel || "default");

      const response = await authFetch("/api/voice-lab/tts", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        throw new Error(`TTS failed (${response.status})`);
      }

      const arrayBuffer = await response.arrayBuffer();
      const base64Audio = Buffer.from(arrayBuffer).toString("base64");
      const contentType = response.headers.get("content-type") || "audio/mpeg";
      const extension = contentType.includes("wav") ? "wav" : "mp3";
      const filePath = `${cacheDirectory}voice-lab-tts-${Date.now()}.${extension}`;

      await writeAsStringAsync(filePath, base64Audio, {
        encoding: EncodingType.Base64,
      });

      const sound = createAudioPlayer({ uri: filePath }, { updateInterval: 500 });

      playbackSoundRef.current = sound;
      playbackPathRef.current = filePath;
      const subscription = sound.addListener(
        "playbackStatusUpdate",
        (status: AudioStatus) => {
          if (!status.isLoaded || !status.didJustFinish) {
            return;
          }
          if (playbackSoundRef.current !== sound) {
            subscription.remove();
            return;
          }
          subscription.remove();
          playbackStatusSubscriptionRef.current = null;
          void cleanupPlayback();
        },
      );
      playbackStatusSubscriptionRef.current = subscription;
      sound.play();
    } catch (error) {
      void showNativeAlert({
        title: "TTS failed",
        message: await getErrorMessage(error),
      });
    } finally {
      setLoadingTts(false);
    }
  };

  const handleLlmTest = async () => {
    if (!llmInput.trim()) {
      setLlmOutput("Enter a prompt for the LLM check.");
      return;
    }

    setLoadingLlm(true);
    try {
      const formData = new FormData();
      formData.append("text", llmInput.trim());

      const response = await authFetch("/api/voice-lab/llm", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        throw new Error(`LLM failed (${response.status})`);
      }

      const result = (await response.json()) as { text?: string };
      setLlmOutput(result?.text || "(empty response)");
    } catch (error) {
      setLlmOutput(await getErrorMessage(error));
    } finally {
      setLoadingLlm(false);
    }
  };

  const startRecording = async () => {
    try {
      await cleanupRecording();
      await requestRecordingPermissionsAsync();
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
    } catch (error) {
      void showNativeAlert({
        title: "Recording failed",
        message: await getErrorMessage(error),
      });
    }
  };

  const stopRecording = async () => {
    if (!recordingRef.current) {
      return;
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
    } catch (error) {
      recordingRef.current = null;
      setRecordingState("idle");
      void showNativeAlert({
        title: "Recording failed",
        message: await getErrorMessage(error),
      });
    }
  };

  const handleTranscribe = async () => {
    if (!recordingUri || !recordingMimeType) {
      setTranscript("Record a short sample first.");
      return;
    }

    setLoadingStt(true);
    try {
      const formData = new FormData();
      formData.append("provider", provider);
      formData.append("file", {
        uri: recordingUri,
        name: recordingUri.endsWith(".wav") ? "voice-lab.wav" : "voice-lab.m4a",
        type: recordingMimeType,
      } as never);

      const response = await authFetch("/api/voice-lab/stt", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        throw new Error(`STT failed (${response.status})`);
      }

      const result = (await response.json()) as { text?: string };
      setTranscript(result?.text || "(empty transcript)");
    } catch (error) {
      void showNativeAlert({
        title: "Transcription failed",
        message: await getErrorMessage(error),
      });
    } finally {
      setLoadingStt(false);
    }
  };

  const toggleLiveProbe = async () => {
    if (liveSocketRef.current) {
      appendLiveLog("Disconnected probe.");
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
        appendLiveLog(`Connected to ${provider} live probe.`);
        socket.send(`mobile-lab-ping:${provider}`);
      };

      socket.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data as string) as {
            type?: string;
            content?: string;
          };
          appendLiveLog(
            `${payload.type || "message"}: ${payload.content || ""}`,
          );
        } catch {
          appendLiveLog(`message: ${String(event.data)}`);
        }
      };

      socket.onerror = () => {
        setLiveStatus("error");
        appendLiveLog("WebSocket error.");
      };

      socket.onclose = () => {
        liveSocketRef.current = null;
        setLiveStatus("offline");
        appendLiveLog("Socket closed.");
      };
    } catch (error) {
      setLiveStatus("error");
      appendLiveLog(`Probe setup failed: ${await getErrorMessage(error)}`);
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
    appendLiveLog(`sent: ${message}`);
  };

  const currentVoice = availableVoices.find(
    (voice) => getVoiceId(voice) === ttsVoiceId,
  );
  const previewModels = availableModels.slice(0, 3);

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <View
        className="h-14 flex-row items-center justify-between px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft color={colorTokens.text.primary} size={24} />
        </TouchableOpacity>
        <View className="flex-row items-center">
          <Beaker size={16} color={colorTokens.text.primary} />
          <Text className="text-text-primary font-bold ml-2 text-base">
            Voice Lab
          </Text>
          <View style={styles.deprecatedBadge}>
            <Text style={styles.deprecatedBadgeText}>DEPRECATED</Text>
          </View>
        </View>
        <TouchableOpacity
          onPress={() => void refetch()}
          disabled={isFetching}
          className="w-9 h-9 rounded-full items-center justify-center bg-surface-canvas border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          {isFetching ? (
            <ActivityIndicator size="small" color={colorTokens.text.primary} />
          ) : (
            <RefreshCw color={colorTokens.text.primary} size={16} />
          )}
        </TouchableOpacity>
      </View>

      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        <Text className="text-text-muted text-xs uppercase font-bold mb-2">
          Provider
        </Text>
        <View className="flex-row flex-wrap gap-2 mb-6">
          {availableProviders.map((p) => (
            <TouchableOpacity
              key={p}
              onPress={() => setProvider(p)}
              className={`px-3 py-2 rounded-lg border ${
                provider === p
                  ? "bg-action-primary-bg/10 border-action-primary-bg"
                  : "bg-surface-card border-border-default"
              }`}
              style={
                provider === p
                  ? nativeWindFallbacks.primarySelected
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text
                className={`text-xs font-bold uppercase ${
                  provider === p ? "text-action-primary-bg" : "text-text-secondary"
                }`}
              >
                {p}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center">
              <Zap size={16} color={accentColor} />
              <Text className="text-text-primary font-bold ml-2">
                {provider === "deepgram"
                  ? "Deepgram Diagnostics"
                  : "Provider Diagnostics"}
              </Text>
            </View>
            <Text className="text-text-muted text-xs uppercase font-bold">
              {isLoading ? "loading" : provider}
            </Text>
          </View>
          <View className="mt-3 gap-2">
            <Text className="text-text-secondary text-sm">
              Voices: {availableVoices.length || 0} | Models:{" "}
              {availableModels.length || 0}
            </Text>
            <Text className="text-text-secondary text-sm">
              Default voice: {getVoiceLabel(currentVoice || availableVoices[0])}
            </Text>
            <Text className="text-text-secondary text-sm">
              Preferred model: {ttsModel || availableModels[0] || "default"}
            </Text>
            {provider === "deepgram" && (
              <Text className="text-text-muted text-xs leading-5">
                Mobile now probes Deepgram via REST `stt`/`tts` plus the shared
                live websocket echo route, matching the same backend surface the
                web lab uses.
              </Text>
            )}
            {previewModels.length > 0 && (
              <Text className="text-text-muted text-xs leading-5">
                Model preview: {previewModels.join(", ")}
              </Text>
            )}
          </View>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center mb-3">
            <Volume2 size={16} color={colorTokens.text.primary} />
            <Text className="text-text-primary font-bold ml-2">TTS Check</Text>
          </View>
          <TextInput
            value={ttsText}
            onChangeText={(value) => {
              setTtsText(value);
              if (ttsValidationMessage) setTtsValidationMessage("");
            }}
            className="bg-surface-canvas border border-border-default rounded-lg px-3 py-2 text-text-primary mb-3"
            style={nativeWindFallbacks.borderDefault}
            placeholder="Enter text"
            placeholderTextColor={colorTokens.text.muted}
            multiline
          />
          {ttsValidationMessage ? (
            <Text
              accessibilityLiveRegion="polite"
              className="mb-3 text-xs text-action-destructive-bg"
              testID="voice-lab-tts-validation"
            >
              {ttsValidationMessage}
            </Text>
          ) : null}
          <View className="flex-row flex-wrap gap-2 mb-3">
            {availableVoices.slice(0, 6).map((voice) => {
              const voiceId = getVoiceId(voice);
              return (
                <TouchableOpacity
                  key={voiceId}
                  onPress={() => setTtsVoiceId(voiceId)}
                  className={`px-3 py-2 rounded-lg border ${
                    ttsVoiceId === voiceId
                      ? "bg-action-primary-bg/10 border-action-primary-bg"
                      : "bg-surface-canvas border-border-default"
                  }`}
                  style={
                    ttsVoiceId === voiceId
                      ? nativeWindFallbacks.primarySelected
                      : nativeWindFallbacks.borderDefault
                  }
                >
                  <Text
                    className={`text-xs font-bold ${
                      ttsVoiceId === voiceId
                        ? "text-action-primary-bg"
                        : "text-text-secondary"
                    }`}
                  >
                    {getVoiceLabel(voice)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {availableModels.length > 0 ? (
            <View className="mb-3">
              <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
                Model
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {availableModels.slice(0, 6).map((model) => (
                  <TouchableOpacity
                    key={model}
                    onPress={() => setTtsModel(model)}
                    className={`px-3 py-2 rounded-lg border ${
                      ttsModel === model
                        ? "bg-action-info-bg/10 border-action-info-bg"
                        : "bg-surface-canvas border-border-default"
                    }`}
                    style={
                      ttsModel === model
                        ? nativeWindFallbacks.infoSelected
                        : nativeWindFallbacks.borderDefault
                    }
                  >
                    <Text
                      className={`text-xs font-bold ${
                        ttsModel === model
                          ? "text-action-info-bg"
                          : "text-text-secondary"
                      }`}
                    >
                      {model}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          ) : null}
          <TouchableOpacity
            onPress={handleTtsTest}
            disabled={loadingTts}
            className="bg-action-primary-bg/10 border border-action-primary-bg/30 rounded-lg py-3 items-center"
            style={nativeWindFallbacks.primarySoft}
          >
            {loadingTts ? (
              <ActivityIndicator size="small" color={colorTokens.text.primary} />
            ) : (
              <Text className="text-action-primary-bg text-xs font-bold uppercase">
                Generate And Play Audio
              </Text>
            )}
          </TouchableOpacity>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center mb-3">
            <Mic size={16} color={colorTokens.text.primary} />
            <Text className="text-text-primary font-bold ml-2">STT Check</Text>
          </View>
          <Text className="text-text-muted text-xs leading-5 mb-3">
            Record a short clip, then send the capture through
            `/api/voice-lab/stt`.
          </Text>
          <View className="flex-row gap-3 mb-3">
            <TouchableOpacity
              onPress={() =>
                void (recordingState === "recording"
                  ? stopRecording()
                  : startRecording())
              }
              className={`flex-1 rounded-lg py-3 items-center ${
                recordingState === "recording"
                  ? "bg-status-error-fg/10 border border-status-error-fg/30"
                  : "bg-surface-canvas border border-border-default"
              }`}
              style={
                recordingState === "recording"
                  ? nativeWindFallbacks.dangerSoft
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text
                className={`text-xs font-bold uppercase ${
                  recordingState === "recording"
                    ? "text-status-error-fg"
                    : "text-text-primary"
                }`}
              >
                {recordingState === "recording"
                  ? "Stop Recording"
                  : "Start Recording"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleTranscribe}
              disabled={loadingStt || recordingState !== "captured"}
              className={`flex-1 rounded-lg py-3 items-center border ${
                loadingStt || recordingState !== "captured"
                  ? "bg-surface-canvas border-border-default opacity-50"
                  : "bg-action-info-bg/10 border-action-info-bg/30"
              }`}
              style={
                loadingStt || recordingState !== "captured"
                  ? nativeWindFallbacks.borderDefault
                  : nativeWindFallbacks.infoSoft
              }
            >
              {loadingStt ? (
                <ActivityIndicator size="small" color={colorTokens.status.info} />
              ) : (
                <Text className="text-action-info-bg text-xs font-bold uppercase">
                  Transcribe Capture
                </Text>
              )}
            </TouchableOpacity>
          </View>
          <Text className="text-text-muted text-xs mb-3">
            State: {recordingState}
          </Text>
          <View
            className="p-3 rounded-lg bg-surface-canvas border border-border-default min-h-[96px]"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-secondary text-sm leading-6">
              {transcript || "No transcription yet."}
            </Text>
          </View>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-3">
            <View className="flex-row items-center">
              <Radio size={16} color={colorTokens.text.primary} />
              <Text className="text-text-primary font-bold ml-2">
                Live Probe
              </Text>
            </View>
            <View className="flex-row items-center gap-2">
              <TouchableOpacity onPress={() => setLiveLogs([])}>
                <Text className="text-text-muted text-[10px] font-bold uppercase">
                  Clear
                </Text>
              </TouchableOpacity>
              <Text className="text-text-muted text-xs uppercase font-bold">
                {liveStatus}
              </Text>
            </View>
          </View>
          <View className="flex-row gap-3 mb-3">
            <TouchableOpacity
              onPress={() => void toggleLiveProbe()}
              className={`flex-1 rounded-lg py-3 items-center border ${
                liveSocketRef.current
                  ? "bg-status-error-fg/10 border-status-error-fg/30"
                  : "bg-action-primary-bg/10 border-action-primary-bg/30"
              }`}
              style={
                liveSocketRef.current
                  ? nativeWindFallbacks.dangerSoft
                  : nativeWindFallbacks.primarySoft
              }
            >
              <Text
                className={`text-xs font-bold uppercase ${
                  liveSocketRef.current
                    ? "text-status-error-fg"
                    : "text-action-primary-bg"
                }`}
              >
                {liveSocketRef.current ? "Disconnect Probe" : "Connect Probe"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={sendLivePing}
              disabled={!liveSocketRef.current}
              className={`flex-1 rounded-lg py-3 items-center border ${
                liveSocketRef.current
                  ? "bg-surface-canvas border-border-default"
                  : "bg-surface-canvas border-border-default opacity-50"
              }`}
              style={nativeWindFallbacks.borderDefault}
            >
              <View className="flex-row items-center">
                <Send size={14} color={colorTokens.text.primary} />
                <Text className="text-text-primary text-xs font-bold uppercase ml-2">
                  Send Ping
                </Text>
              </View>
            </TouchableOpacity>
          </View>
          <View
            className="p-3 rounded-lg bg-surface-canvas border border-border-default min-h-[120px]"
            style={nativeWindFallbacks.borderDefault}
          >
            {liveLogs.length === 0 ? (
              <Text className="text-text-muted text-xs leading-5">
                No live logs yet. Connect to verify websocket auth, routing, and
                echo.
              </Text>
            ) : (
              liveLogs.map((line) => (
                <Text
                  key={line}
                  className="text-text-secondary text-xs leading-5 font-mono"
                >
                  {line}
                </Text>
              ))
            )}
          </View>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center mb-3">
            <Bot size={16} color={colorTokens.status.info} />
            <Text className="text-text-primary font-bold ml-2">
              LLM Loop Test
            </Text>
          </View>
          <TextInput
            value={llmInput}
            onChangeText={setLlmInput}
            className="bg-surface-canvas border border-border-default rounded-lg px-3 py-2 text-text-primary"
            style={nativeWindFallbacks.borderDefault}
            placeholder="Ask something"
            placeholderTextColor={colorTokens.text.muted}
            multiline
          />
          <TouchableOpacity
            onPress={handleLlmTest}
            disabled={loadingLlm}
            className="mt-3 bg-action-info-bg/10 border border-action-info-bg/30 rounded-lg py-2 items-center"
            style={nativeWindFallbacks.infoSoft}
          >
            {loadingLlm ? (
              <ActivityIndicator size="small" color={colorTokens.status.info} />
            ) : (
              <Text className="text-action-info-bg text-xs font-bold uppercase">
                Run LLM Test
              </Text>
            )}
          </TouchableOpacity>
          {!!llmOutput && (
            <View
              className="mt-3 p-3 rounded-lg bg-surface-canvas border border-border-default"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-secondary text-sm leading-6">
                {llmOutput}
              </Text>
            </View>
          )}
        </View>

        <TouchableOpacity
          onPress={() => router.push(mobileRoutes.voice())}
          className="bg-surface-card border border-border-default rounded-xl p-4 flex-row items-center justify-center"
          style={nativeWindFallbacks.borderDefault}
        >
          <Mic size={16} color={colorTokens.text.primary} />
          <Text className="text-text-primary font-bold ml-2">
            Open Voice Mode Conversation
          </Text>
        </TouchableOpacity>

        <View className="mt-4">
          <Text className="text-text-muted text-xs">
            Config loaded:{" "}
            {isLoading ? "loading..." : availableProviders.join(", ") || "none"}
          </Text>
        </View>
      </ScrollView>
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
