import { useEffect, useState, useRef, useId } from "react";
import { Card, Button, useToast } from "../ui";
import { Play, Download, Volume2 } from "lucide-react";
import { requestAuthenticatedTtsAudio } from "../../utils/ttsAudio";

const TTSPanel = () => {
  const [text, setText] = useState(
    "Hello, this is a test of the neural voice synthesis system.",
  );
  const [loading, setLoading] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const autoplayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { addToast } = useToast();

  const textId = useId();

  const releaseAudio = () => {
    if (autoplayTimerRef.current) {
      clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
      audioRef.current.load();
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      requestRef.current?.abort();
      releaseAudio();
    };
  }, []);

  const handleGenerate = async () => {
    if (!text.trim()) return;

    const generation = generationRef.current + 1;
    generationRef.current = generation;
    requestRef.current?.abort();
    releaseAudio();
    setAudioUrl(null);
    const controller = new AbortController();
    requestRef.current = controller;

    setLoading(true);

    try {
      const blob = await requestAuthenticatedTtsAudio(
        text,
        {},
        controller.signal,
      );
      if (
        generationRef.current !== generation ||
        controller.signal.aborted
      )
        return;
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      setAudioUrl(url);

      // Auto play
      autoplayTimerRef.current = setTimeout(() => {
        if (generationRef.current === generation && audioRef.current) {
          void audioRef.current.play();
        }
        autoplayTimerRef.current = null;
      }, 100);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error(err);
      addToast("Generation Failed", "error");
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      if (generationRef.current === generation) setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card title="Configuration">
        <div className="space-y-4">
          <p className="text-xs font-mono text-text-muted">
            Uses the backend-configured Speech Synthesis provider and its
            default voice. Product requests never select a vendor or model.
          </p>

          {/* Text Input */}
          <div className="space-y-1">
            <label
              htmlFor={textId}
              className="text-xs font-mono font-bold text-text-muted uppercase"
            >
              Input Text
            </label>
            <textarea
              id={textId}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={5}
              className="w-full bg-surface-raised border border-border text-text-primary px-4 py-3 text-sm focus:border-status-info-fg focus:outline-none resize-none font-serif leading-relaxed"
            />
          </div>

          <Button
            fullWidth
            variant="primary"
            onClick={handleGenerate}
            isLoading={loading}
            disabled={loading}
          >
            {loading ? "Synthesizing..." : "Generate Audio"}
          </Button>
        </div>
      </Card>

      <Card
        title="Output Preview"
        className="flex flex-col justify-center items-center min-h-[300px]"
      >
        {audioUrl ? (
          <div className="text-center w-full animate-in fade-in duration-500">
            <div className="w-24 h-24 rounded-full bg-status-info-fg/10 flex items-center justify-center mx-auto mb-6 border border-status-info-fg shadow-[0_0_20px_rgb(var(--color-status-info-fg-rgb)/0.3)]">
              <Volume2 className="text-status-info-fg w-10 h-10 animate-pulse" />
            </div>

            <audio
              ref={audioRef}
              controls
              src={audioUrl}
              className="w-full mb-6"
            />

            <div className="flex justify-center gap-4">
              <Button
                size="sm"
                variant="outline"
                onClick={() => audioRef.current?.play()}
              >
                <Play size={14} className="mr-2" /> Replay
              </Button>
              <a href={audioUrl} download={`speech-${Date.now()}`}>
                <Button size="sm" variant="ghost">
                  <Download size={14} className="mr-2" /> Download
                </Button>
              </a>
            </div>
          </div>
        ) : (
          <div className="text-center text-text-muted/30">
            <Volume2 size={48} className="mx-auto mb-2" />
            <p className="font-mono text-sm">Waiting for generation...</p>
          </div>
        )}
      </Card>
    </div>
  );
};

export default TTSPanel;
