import { useState, useRef, useId } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Card, Button, useToast } from "../ui";
import { Mic, StopCircle, Upload, FileAudio, RefreshCw } from "lucide-react";
import { authFetch } from "../../api/auth";
import { getVoiceLabFailureDescriptor } from "./voiceLabFailure";

interface STTProviderConfig {
  [key: string]: unknown;
}

interface STTConfig {
  [provider: string]: STTProviderConfig;
}

interface STTResponse {
  text?: string;
}

interface STTPanelProps {
  config?: STTConfig | null;
  fixedProvider?: string | null;
}

const STTPanel = ({ config, fixedProvider = null }: STTPanelProps) => {
  const { addToast } = useToast();
  const { formatMessage, t } = useI18n();
  const providerId = useId();
  const [provider, setProvider] = useState(fixedProvider || "deepgram");
  const [isRecording, setIsRecording] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [transcript, setTranscript] = useState("");
  const [loading, setLoading] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaRecorderRef.current = new MediaRecorder(stream);
      chunksRef.current = [];

      mediaRecorderRef.current.ondataavailable = (e: BlobEvent) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      mediaRecorderRef.current.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        setAudioBlob(blob);
        const tracks = stream.getTracks();
        tracks.forEach((track) => track.stop());
      };

      mediaRecorderRef.current.start();
      setIsRecording(true);
    } catch (error) {
      const message = getVoiceLabFailureDescriptor(
        error,
        "voice_lab.microphone.start",
        describeMessage("voice:lab.failure.microphoneBrowser"),
      );
      addToast(formatMessage(message), "error", undefined, {
        label: t("voice:lab.common.tryAgain"),
        onClick: () => void startRecording(),
      });
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const handleTranscribe = async () => {
    if (!audioBlob) return;
    setLoading(true);
    try {
      const formData = new FormData();
      formData.append("provider", provider);
      formData.append("file", audioBlob, "recording.webm");

      const response = await authFetch("/api/voice-lab/stt", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) throw new Error("STT Failed");

      const data = (await response.json()) as STTResponse;
      setTranscript(data.text || "");
    } catch (error) {
      const message = getVoiceLabFailureDescriptor(
        error,
        "voice_lab.transcription.create",
        describeMessage("voice:lab.failure.transcriptionCreate"),
      );
      addToast(formatMessage(message), "error", undefined, {
        label: t("voice:lab.common.tryAgain"),
        onClick: () => void handleTranscribe(),
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card title={t("voice:lab.stt.title")}>
        <div className="space-y-6">
          {/* Provider Select */}
          {!fixedProvider && (
            <div className="space-y-1">
              <label
                htmlFor={providerId}
                className="text-xs font-mono font-bold text-text-muted uppercase"
              >
                {t("voice:lab.common.transcriptionService")}
              </label>
              <select
                id={providerId}
                aria-label={t("voice:lab.common.transcriptionService")}
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="w-full bg-surface-raised border border-border text-text-primary px-4 py-2.5 text-sm font-mono focus:border-status-info-fg focus:outline-none"
              >
                {config &&
                  Object.keys(config).map((p) => (
                    <option key={p} value={p}>
                      {p.toUpperCase()}
                    </option>
                  ))}
              </select>
            </div>
          )}

          {/* Recorder */}
          <div className="border border-dashed border-border bg-surface-raised/50 p-8 rounded-lg text-center transition-all hover:border-text-secondary">
            {!audioBlob ? (
              isRecording ? (
                <div className="space-y-4" aria-live="polite">
                  <div className="w-16 h-16 rounded-full bg-status-error-fg/20 flex items-center justify-center mx-auto animate-pulse">
                    <Mic className="text-status-error-fg w-8 h-8" />
                  </div>
                  <p className="font-mono text-sm text-status-error-fg font-bold">
                    {t("voice:lab.common.recording")}
                  </p>
                  <Button
                    variant="danger"
                    onClick={stopRecording}
                    aria-label={t("voice:lab.stt.stopRecording")}
                  >
                    <StopCircle className="me-2 h-4 w-4" />
                    {t("voice:lab.common.stopRecording")}
                  </Button>
                </div>
              ) : (
                <div className="space-y-4" aria-live="polite">
                  <div className="w-16 h-16 rounded-full bg-border/20 flex items-center justify-center mx-auto">
                    <Mic className="text-text-muted w-8 h-8" />
                  </div>
                  <p className="font-mono text-sm text-text-muted">
                    {t("voice:lab.common.startWhenReady")}
                  </p>
                  <Button variant="outline" onClick={startRecording}>
                    <Mic className="me-2 h-4 w-4" />
                    {t("voice:lab.common.startMicrophone")}
                  </Button>
                </div>
              )
            ) : (
              <div className="space-y-4">
                <div className="w-16 h-16 rounded-full bg-action-primary-bg/20 flex items-center justify-center mx-auto">
                  <FileAudio className="text-action-primary-bg w-8 h-8" />
                </div>
                <p className="font-mono text-sm text-text-muted">
                  {t("voice:lab.common.captureReady")}
                </p>
                <div className="flex justify-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAudioBlob(null)}
                  >
                    <RefreshCw size={14} className="me-2" />
                    {t("voice:lab.common.recordAgain")}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleTranscribe}
                    isLoading={loading}
                  >
                    <Upload size={14} className="me-2" />
                    {t("voice:lab.common.transcribe")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </Card>

      <Card
        title={t("voice:lab.common.transcription")}
        className="min-h-[300px] flex flex-col"
      >
        {transcript ? (
          <div className="flex-grow bg-surface-raised p-4 rounded border border-border font-serif text-lg leading-relaxed whitespace-pre-wrap animate-in fade-in slide-in-from-bottom-2">
            {transcript}
          </div>
        ) : (
          <div className="flex-grow flex items-center justify-center text-text-muted/30 font-mono text-sm">
            {t("voice:lab.common.noTranscription")}
          </div>
        )}
      </Card>
    </div>
  );
};

export default STTPanel;
