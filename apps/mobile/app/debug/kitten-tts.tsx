import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  ActivityIndicator,
  Button,
  ScrollView,
  Text,
  TextInput,
} from "react-native";
import { Redirect, Stack } from "expo-router";
import { createAudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { claimShortAudio } from "@noquitlingo/shared";
import { useSettingsStore } from "@noquitlingo/store";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  NANO_VOICES,
  isNanoVoice,
  type NanoVoiceId,
} from "@noquitlingo/shared/speech/nano/catalog";
import {
  getNativeNanoEngine,
  nativeNanoPreparation,
} from "../../src/services/NanoSpeechService";
import { useNanoPreparationStatus } from "@noquitlingo/shared/speech/nano/use-preparation";
import { NanoPreparationRow } from "../../src/features/settings/NanoPreparationRow";
import { ExpoSettingsPicker } from "../../src/features/settings/ExpoSettingsControls";
import { reportMobileActionFailure } from "../../src/utils/mobileActionFailure";

// Learning content, deliberately independent of the UI locale.
const EXAMPLE =
  "Hello! This is a pronunciation test. I would like a glass of water.";

/** Developer-only listening surface for the exact production Nano frontend/runtime. */
export default function NanoSpeechDiagnostic() {
  const { t } = useI18n();
  const preparationStatus = useNanoPreparationStatus(nativeNanoPreparation);
  const savedVoice = useSettingsStore(
    (state) => state.lookupPronunciationClientVoice,
  );
  const [voice, setVoice] = useState<NanoVoiceId>(savedVoice);
  const [text, setText] = useState(EXAMPLE);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lastUri, setLastUri] = useState<string | null>(null);
  const mounted = useRef(true);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const cleanupPlayer = useRef<() => void>(() => undefined);
  const releaseAudio = useRef<() => void>(() => undefined);
  const lastFile = useRef<File | null>(null);

  const stop = useCallback(() => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = null;
    const cleanup = cleanupPlayer.current;
    cleanupPlayer.current = () => undefined;
    try {
      cleanup();
    } catch {
      /* An interrupted player may already be released. */
    }
    releaseAudio.current();
    releaseAudio.current = () => undefined;
    if (mounted.current) setBusy(false);
  }, []);

  useEffect(() => {
    stop();
    setVoice(savedVoice);
  }, [savedVoice, stop]);

  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") stop();
    });
    return () => {
      mounted.current = false;
      subscription.remove();
      stop();
      if (lastFile.current?.exists) lastFile.current.delete();
    };
  }, [stop]);

  async function speak() {
    if (nativeNanoPreparation.getStatus() !== "ready") return;
    stop();
    const epoch = ++generation.current;
    const abort = new AbortController();
    controller.current = abort;
    const current = () =>
      mounted.current && generation.current === epoch && !abort.signal.aborted;
    const lease = claimShortAudio(stop);
    releaseAudio.current = lease.release;
    setBusy(true);
    setFailed(false);
    try {
      await lease.ready;
      const result = await (
        await getNativeNanoEngine()
      ).synthesize(text, voice, abort.signal);
      if (!current()) return;
      const file = new File(
        Paths.cache,
        `nano-diagnostic-${Date.now()}-${epoch}.wav`,
      );
      file.write(result.wav);
      if (lastFile.current?.exists) lastFile.current.delete();
      lastFile.current = file;
      setLastUri(file.uri);
      const player = createAudioPlayer({ uri: file.uri });
      const subscription = player.addListener(
        "playbackStatusUpdate",
        (status) => {
          if (!current()) return;
          if (status.error) {
            setFailed(true);
            stop();
          } else if (status.didJustFinish) stop();
        },
      );
      cleanupPlayer.current = () => {
        subscription.remove();
        try {
          player.pause();
        } finally {
          player.remove();
        }
      };
      player.play();
    } catch (error) {
      if (current()) {
        setFailed(true);
        reportMobileActionFailure(error, {
          operation: "diagnostics.nano.play",
          severity: "error",
        });
      }
    } finally {
      if (current()) setBusy(false);
    }
  }

  async function share() {
    if (!lastUri) return;
    stop();
    try {
      await shareAsync(lastUri, {
        mimeType: "audio/wav",
        UTI: "com.microsoft.waveform-audio",
      });
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "diagnostics.nano.share",
        severity: "error",
      });
    }
  }

  if (!__DEV__) return <Redirect href="/(tabs)/settings" />;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 24, gap: 16 }}
      keyboardShouldPersistTaps="handled"
      testID="nano-speech-diagnostic"
    >
      <Stack.Screen
        options={{
          title: t("settings:lookupPronunciation.client"),
          headerShown: true,
        }}
      />
      <NanoPreparationRow />
      <Text className="text-text-primary">
        {t("diagnostics:nanoSpeech.input")}
      </Text>
      <TextInput
        accessibilityLabel={t("diagnostics:nanoSpeech.input")}
        testID="nano-speech-text"
        value={text}
        multiline
        maxLength={2000}
        editable={!busy}
        onChangeText={(value) => {
          stop();
          setText(value);
        }}
        className="border border-border-default rounded-xl p-3 text-text-primary"
        style={{ minHeight: 120 }}
      />
      <ExpoSettingsPicker
        accessibilityLabel={t("settings:lookupPronunciation.clientVoiceTitle")}
        value={voice}
        enabled={!busy}
        options={NANO_VOICES.map((item) => ({
          value: item.id,
          label: item.name,
        }))}
        onValueChange={(value) => {
          if (isNanoVoice(value)) {
            stop();
            setVoice(value);
          }
        }}
      />
      <Button
        title={t("diagnostics:nanoSpeech.speak")}
        onPress={() => void speak()}
        disabled={busy || !text.trim() || preparationStatus !== "ready"}
        testID="nano-speech-play"
      />
      <Button
        title={t("diagnostics:nanoSpeech.stop")}
        onPress={stop}
        testID="nano-speech-stop"
      />
      <Button
        title={t("diagnostics:nanoSpeech.share")}
        onPress={() => void share()}
        disabled={busy || !lastUri}
        testID="nano-speech-share"
      />
      {busy && (
        <ActivityIndicator accessibilityLabel={t("common:status.loading")} />
      )}
      {failed && (
        <Text accessibilityLiveRegion="polite">
          {t("diagnostics:common.failed")}
        </Text>
      )}
    </ScrollView>
  );
}
