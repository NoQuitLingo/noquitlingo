import type { RefObject } from "react";
import { Download, Play, Volume2 } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

import { Button, Card } from "../ui";

export type TTSPanelSurfaceState =
  | { phase: "idle" }
  | { phase: "generating" }
  | { phase: "ready"; audioUrl: string };

export type TTSPanelSurfaceActions = {
  changeText: (text: string) => void;
  generate: () => void;
  replay: () => void;
};

export type TTSPanelSurfaceProps = {
  actions: TTSPanelSurfaceActions;
  audioRef: RefObject<HTMLAudioElement | null>;
  downloadName: string;
  generationDisabled?: boolean;
  state: TTSPanelSurfaceState;
  text: string;
  textId: string;
};

export function TTSPanelSurface({
  actions,
  audioRef,
  downloadName,
  generationDisabled = false,
  state,
  text,
  textId,
}: TTSPanelSurfaceProps) {
  const { t } = useI18n();
  const isGenerating = state.phase === "generating";

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
      <Card title={t("voice:lab.ttsTool.settings")}>
        <div className="space-y-4">
          <p className="font-mono text-xs text-text-muted">
            {t("voice:lab.ttsTool.description")}
          </p>

          <div className="space-y-1">
            <label
              htmlFor={textId}
              className="font-mono text-xs font-bold uppercase text-text-muted"
            >
              {t("voice:lab.tts.textLabel")}
            </label>
            <textarea
              id={textId}
              value={text}
              onChange={(event) => actions.changeText(event.target.value)}
              rows={5}
              className="w-full resize-none border border-border bg-surface-raised px-4 py-3 font-serif text-sm leading-relaxed text-text-primary focus:border-status-info-fg focus:outline-none"
            />
          </div>

          <Button
            fullWidth
            variant="primary"
            onClick={actions.generate}
            isLoading={isGenerating}
            disabled={isGenerating || generationDisabled}
          >
            {t(
              isGenerating
                ? "voice:lab.ttsTool.generating"
                : "voice:lab.ttsTool.generate",
            )}
          </Button>
        </div>
      </Card>

      <Card
        title={t("voice:lab.ttsTool.playback")}
        className="flex min-h-[300px] flex-col items-center justify-center"
      >
        {state.phase === "ready" ? (
          <div className="animate-in w-full text-center fade-in duration-500">
            <div className="mx-auto mb-6 flex h-24 w-24 items-center justify-center rounded-full border border-status-info-fg bg-status-info-fg/10 shadow-[0_0_20px_rgb(var(--color-status-info-fg-rgb)/0.3)]">
              <Volume2 className="h-10 w-10 animate-pulse text-status-info-fg" />
            </div>

            <audio
              ref={audioRef}
              controls
              src={state.audioUrl}
              aria-label={t("voice:lab.ttsTool.generatedSpeech")}
              className="mb-6 w-full"
            />

            <div className="flex justify-center gap-4">
              <Button size="sm" variant="outline" onClick={actions.replay}>
                <Play size={14} className="me-2" />
                {t("voice:lab.ttsTool.replay")}
              </Button>
              <a
                href={state.audioUrl}
                download={downloadName}
                className="inline-flex items-center rounded-xl px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
              >
                <Download size={14} className="me-2" />
                {t("voice:lab.ttsTool.download")}
              </a>
            </div>
          </div>
        ) : (
          <div className="text-center text-text-muted/30">
            <Volume2 size={48} className="mx-auto mb-2" />
            <p className="font-mono text-sm">{t("voice:lab.ttsTool.ready")}</p>
          </div>
        )}
      </Card>
    </div>
  );
}
