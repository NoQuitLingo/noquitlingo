import { Keyboard, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import CollocationDifficultySwitch from "../../components/content/shared/CollocationDifficultySwitch";

type KeymapMode = "vim" | "standard";

interface PlayerToolbarProps {
  sourceType: string | undefined;
  focusListening: boolean;
  onSetFocusListening: (next: boolean) => void;
  subtitleOffsetLabel: string;
  subtitleOffsetStepSeconds: number;
  onAdjustSubtitleOffset: (delta: number) => void;
  onResetSubtitleOffset: () => void;
  showSessionSettings: boolean;
  onToggleSessionSettings: () => void;
  showHotkeyHelp: boolean;
  onToggleHotkeyHelp: () => void;
  keymapMode: KeymapMode;
  onSetKeymapMode: (mode: KeymapMode) => void;
  focusReplayNotice: string | null;
  collocationDifficultySwitch?: ReactNode;
}

const toolbarControlCardClass =
  "flex min-w-0 flex-col gap-1 rounded-md border border-border bg-surface-canvas/70 px-2.5 py-2";
const toolbarLabelClass =
  "text-[10px] font-mono uppercase tracking-[0.18em] text-text-muted whitespace-nowrap";
const toolbarSegmentClass =
  "inline-flex h-8 items-center rounded-md border border-border bg-surface-card p-0.5";
const toolbarSegmentButtonClass =
  "h-7 px-2.5 rounded text-[10px] leading-none whitespace-nowrap transition-colors";
const toolbarModeSegmentButtonClass =
  "h-7 min-w-0 flex-1 px-2.5 rounded text-[10px] leading-none whitespace-nowrap transition-colors";
const toolbarSubtitleButtonClass =
  "h-7 px-2 rounded text-[10px] leading-none whitespace-nowrap text-text-secondary hover:text-text-primary hover:bg-surface-raised transition-colors";
const mobileToolbarModeButtonClass =
  "h-7 min-w-0 flex-1 px-1.5 rounded text-[10px] leading-none whitespace-nowrap font-mono uppercase tracking-wide transition-colors";
const mobileToolbarIconButtonClass =
  "h-7 w-6 rounded text-[10px] leading-none text-text-secondary hover:text-text-primary hover:bg-surface-raised transition-colors";

export default function PlayerToolbar({
  sourceType,
  focusListening,
  onSetFocusListening,
  subtitleOffsetLabel,
  subtitleOffsetStepSeconds,
  onAdjustSubtitleOffset,
  onResetSubtitleOffset,
  showSessionSettings,
  onToggleSessionSettings,
  showHotkeyHelp,
  onToggleHotkeyHelp,
  keymapMode,
  onSetKeymapMode,
  focusReplayNotice,
  collocationDifficultySwitch,
}: PlayerToolbarProps) {
  return (
    <section className="relative z-10 shrink-0 border-b border-border-default/70 bg-surface-canvas/70 backdrop-blur-sm">
      <div className="max-w-4xl mx-auto px-3 sm:px-4 py-2 sm:py-3 space-y-2">
        <div className="rounded-lg border border-border bg-surface-card/80 px-2 py-2 space-y-2">
          <div
            className={`sm:hidden grid items-center gap-1.5 ${
              sourceType === "podcast"
                ? "grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto]"
                : "grid-cols-[minmax(0,1fr)_auto]"
            }`}
          >
            {sourceType === "podcast" && (
              <div
                className={`inline-flex h-8 min-w-0 items-center rounded-md border p-0.5 ${
                  focusListening
                    ? "border-action-primary-bg/35 bg-action-primary-bg/[0.08]"
                    : "border-border bg-surface-canvas/70"
                }`}
              >
                <button
                  onClick={() => onSetFocusListening(true)}
                  className={`${mobileToolbarModeButtonClass} ${
                    focusListening
                      ? "bg-action-primary-bg/15 text-action-primary-bg"
                      : "text-text-secondary hover:text-text-primary"
                  }`}
                  title="Focus Listening"
                >
                  Focus
                </button>
                <button
                  onClick={() => onSetFocusListening(false)}
                  className={`${mobileToolbarModeButtonClass} ${
                    !focusListening
                      ? "bg-surface-raised text-text-primary"
                      : "text-text-secondary hover:text-text-primary"
                  }`}
                  title="Intensive Listening"
                >
                  Intensive
                </button>
              </div>
            )}

            <div className="inline-flex h-8 min-w-0 items-center rounded-md border border-border bg-surface-canvas/65 p-0.5">
              <button
                onClick={() =>
                  onAdjustSubtitleOffset(-subtitleOffsetStepSeconds)
                }
                className={mobileToolbarIconButtonClass}
                title="Shift subtitles earlier ([)"
              >
                -
              </button>
              <span
                className="inline-flex h-7 min-w-[3.2rem] items-center justify-center px-1 text-[10px] font-mono text-text-secondary"
                title="Subtitle timing offset"
              >
                {subtitleOffsetLabel}
              </span>
              <button
                onClick={() =>
                  onAdjustSubtitleOffset(subtitleOffsetStepSeconds)
                }
                className={mobileToolbarIconButtonClass}
                title="Shift subtitles later (])"
              >
                +
              </button>
              <button
                onClick={onResetSubtitleOffset}
                className={`${mobileToolbarIconButtonClass} border-l border-border`}
                title="Reset subtitle offset (\\)"
              >
                0
              </button>
            </div>

            <button
              onClick={onToggleSessionSettings}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${
                showSessionSettings
                  ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
                  : "border-border bg-surface-canvas/70 text-text-secondary hover:text-text-primary hover:bg-surface-raised"
              }`}
              title="Session controls"
              aria-expanded={showSessionSettings}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="sr-only">Session controls</span>
            </button>
          </div>

          <div className="hidden sm:flex items-stretch gap-2 min-w-0 flex-wrap">
            {sourceType === "podcast" && (
              <div className={`${toolbarControlCardClass} sm:w-[320px]`}>
                <span className={toolbarLabelClass}>Learning Mode</span>
                <div className={`${toolbarSegmentClass} w-full`}>
                  <button
                    onClick={() => onSetFocusListening(true)}
                    className={`${toolbarModeSegmentButtonClass} ${
                      focusListening
                        ? "bg-action-primary-bg/15 text-action-primary-bg"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                    title="Hide transcript and mark unclear moments"
                  >
                    Focus Listening
                  </button>
                  <button
                    onClick={() => onSetFocusListening(false)}
                    className={`${toolbarModeSegmentButtonClass} ${
                      !focusListening
                        ? "bg-surface-raised text-text-primary"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                    title="Keep transcript visible"
                  >
                    Intensive
                  </button>
                </div>
              </div>
            )}

            <div
              className={`${toolbarControlCardClass} sm:min-w-[176px] sm:ml-auto`}
            >
              <span className={toolbarLabelClass}>Subtitle</span>
              <div className={toolbarSegmentClass}>
                <button
                  onClick={() =>
                    onAdjustSubtitleOffset(-subtitleOffsetStepSeconds)
                  }
                  className={toolbarSubtitleButtonClass}
                  title="Shift subtitles earlier ([)"
                >
                  -
                </button>
                <span
                  className="inline-flex h-7 items-center px-2 text-[10px] font-mono text-text-secondary"
                  title="Subtitle timing offset"
                >
                  {subtitleOffsetLabel}
                </span>
                <button
                  onClick={() =>
                    onAdjustSubtitleOffset(subtitleOffsetStepSeconds)
                  }
                  className={toolbarSubtitleButtonClass}
                  title="Shift subtitles later (])"
                >
                  +
                </button>
                <button
                  onClick={onResetSubtitleOffset}
                  className={`${toolbarSubtitleButtonClass} border-l border-border`}
                  title="Reset subtitle offset (\\)"
                >
                  0
                </button>
              </div>
            </div>

            <div className={toolbarControlCardClass}>
              <span className={toolbarLabelClass}>Session</span>
              <button
                onClick={onToggleSessionSettings}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md border px-2.5 text-[10px] font-mono uppercase tracking-wider transition-colors ${
                  showSessionSettings
                    ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
                    : "border-border bg-surface-card text-text-secondary hover:text-text-primary hover:bg-surface-raised"
                }`}
                title="Show additional listening controls"
                aria-expanded={showSessionSettings}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                {showSessionSettings ? "Hide Controls" : "Session"}
              </button>
            </div>
          </div>

          {showSessionSettings && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
              {sourceType === "podcast" && (
                <div className="inline-flex items-center gap-2">
                  <button
                    onClick={onToggleHotkeyHelp}
                    className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[10px] font-mono uppercase tracking-wider transition-colors ${
                      showHotkeyHelp
                        ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
                        : "border-border bg-surface-canvas/80 text-text-secondary hover:text-text-primary hover:border-border-hover"
                    }`}
                    title="Keyboard help (?)"
                  >
                    <Keyboard className="h-3.5 w-3.5" />
                    Hotkeys
                  </button>
                  <span className={toolbarLabelClass}>Keymap</span>
                  <div className={toolbarSegmentClass}>
                    <button
                      onClick={() => onSetKeymapMode("standard")}
                      className={`${toolbarSegmentButtonClass} ${
                        keymapMode === "standard"
                          ? "bg-surface-raised text-text-primary"
                          : "text-text-secondary hover:text-text-primary"
                      }`}
                      title="Use standard shortcuts"
                    >
                      Standard
                    </button>
                    <button
                      onClick={() => onSetKeymapMode("vim")}
                      className={`${toolbarSegmentButtonClass} ${
                        keymapMode === "vim"
                          ? "bg-surface-raised text-text-primary"
                          : "text-text-secondary hover:text-text-primary"
                      }`}
                      title="Use Vim shortcuts"
                    >
                      Vim
                    </button>
                  </div>
                </div>
              )}

              <div className="inline-flex items-center gap-2">
                <span className={toolbarLabelClass}>Collocations</span>
                {collocationDifficultySwitch ?? (
                  <CollocationDifficultySwitch compact toolbar />
                )}
              </div>
            </div>
          )}
        </div>

        {sourceType === "podcast" && focusReplayNotice && (
          <div className="text-[11px] text-action-primary-bg font-mono uppercase tracking-wider">
            {focusReplayNotice}
          </div>
        )}
      </div>
    </section>
  );
}
