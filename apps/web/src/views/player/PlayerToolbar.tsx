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

const toolbarLabelClass =
  "whitespace-nowrap pr-2 font-mono text-[10px] uppercase tracking-[0.18em] text-text-muted";
const toolbarSegmentClass =
  "inline-flex h-8 items-center rounded-md border border-border bg-surface-card p-0.5";
const toolbarFocusClass =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 focus-visible:ring-offset-1 focus-visible:ring-offset-surface-canvas";
const toolbarSegmentButtonClass = `h-7 whitespace-nowrap rounded px-2.5 text-[10px] leading-none transition-colors ${toolbarFocusClass}`;
const toolbarModeSegmentButtonClass = `h-7 min-w-0 flex-1 whitespace-nowrap rounded px-2.5 text-[10px] leading-none transition-colors ${toolbarFocusClass}`;
const toolbarSubtitleButtonClass = `h-7 whitespace-nowrap rounded px-2 text-[10px] leading-none text-text-secondary transition-colors hover:bg-surface-raised hover:text-text-primary ${toolbarFocusClass}`;
const mobileToolbarModeButtonClass = `h-7 min-w-0 flex-1 whitespace-nowrap rounded px-1.5 font-mono text-[10px] uppercase leading-none tracking-wide transition-colors ${toolbarFocusClass}`;

function SubtitleOffsetControls({
  label,
  onAdjust,
  stepSeconds,
}: {
  label: string;
  onAdjust: (delta: number) => void;
  stepSeconds: number;
}) {
  return (
    <div className="inline-flex items-center gap-2">
      <span className={toolbarLabelClass}>Offset</span>
      <div className={toolbarSegmentClass}>
        <button
          type="button"
          onClick={() => onAdjust(-stepSeconds)}
          className={toolbarSubtitleButtonClass}
          title="Shift subtitles earlier ([)"
        >
          -
        </button>
        <span
          className="inline-flex h-7 items-center px-2 font-mono text-[10px] text-text-secondary"
          title="Subtitle timing offset"
        >
          {label}
        </span>
        <button
          type="button"
          onClick={() => onAdjust(stepSeconds)}
          className={toolbarSubtitleButtonClass}
          title="Shift subtitles later (])"
        >
          +
        </button>
      </div>
    </div>
  );
}

function PodcastKeyboardControls({
  keymapMode,
  onSetKeymapMode,
  onToggleHotkeyHelp,
  showHotkeyHelp,
}: {
  keymapMode: KeymapMode;
  onSetKeymapMode: (mode: KeymapMode) => void;
  onToggleHotkeyHelp: () => void;
  showHotkeyHelp: boolean;
}) {
  return (
    <div className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={onToggleHotkeyHelp}
        className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 font-mono text-[10px] uppercase tracking-wider transition-colors ${toolbarFocusClass} ${
          showHotkeyHelp
            ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
            : "border-border bg-surface-canvas/80 text-text-secondary hover:border-border-hover hover:text-text-primary"
        }`}
        title="Keyboard help (?)"
      >
        <Keyboard className="h-3.5 w-3.5" />
        Hotkeys
      </button>
      <div className={toolbarSegmentClass}>
        <button
          type="button"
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
          type="button"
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
  );
}

function CollocationControls({ children }: { children?: ReactNode }) {
  return (
    <div className="inline-flex items-center gap-2">
      <span className={toolbarLabelClass}>Collocations</span>
      {children ?? <CollocationDifficultySwitch compact toolbar />}
    </div>
  );
}

export default function PlayerToolbar({
  sourceType,
  focusListening,
  onSetFocusListening,
  subtitleOffsetLabel,
  subtitleOffsetStepSeconds,
  onAdjustSubtitleOffset,
  showSessionSettings,
  onToggleSessionSettings,
  showHotkeyHelp,
  onToggleHotkeyHelp,
  keymapMode,
  onSetKeymapMode,
  focusReplayNotice,
  collocationDifficultySwitch,
}: PlayerToolbarProps) {
  const isPodcast = sourceType === "podcast";

  return (
    <section className="relative z-10 shrink-0 border-b border-border-default/70 bg-surface-canvas/70 backdrop-blur-sm">
      <div className="mx-auto max-w-6xl space-y-2 px-3 py-2 sm:px-4 sm:py-3">
        <div className="space-y-2">
          <div
            className={`grid items-center gap-1.5 sm:hidden ${
              isPodcast
                ? "grid-cols-[minmax(0,1fr)_auto]"
                : "grid-cols-[auto] justify-end"
            }`}
          >
            {isPodcast ? (
              <div
                className={`inline-flex h-8 min-w-0 items-center rounded-md border p-0.5 ${
                  focusListening
                    ? "border-action-primary-bg/35 bg-action-primary-bg/[0.08]"
                    : "border-border bg-surface-canvas/70"
                }`}
              >
                <button
                  type="button"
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
                  type="button"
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
            ) : null}

            <button
              type="button"
              onClick={onToggleSessionSettings}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${toolbarFocusClass} ${
                showSessionSettings
                  ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
                  : "border-border bg-surface-canvas/70 text-text-secondary hover:bg-surface-raised hover:text-text-primary"
              }`}
              title="Session controls"
              aria-label="Session controls"
              aria-expanded={showSessionSettings}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          </div>

          <div
            data-testid="desktop-listening-controls"
            className="no-scrollbar hidden min-w-0 items-stretch gap-2 overflow-x-auto pb-1 sm:flex"
          >
            {isPodcast ? (
              <div className={`${toolbarSegmentClass} w-[320px] shrink-0`}>
                <button
                  type="button"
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
                  type="button"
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
            ) : null}

            <div className="shrink-0 border-l border-border/80 px-2">
              <SubtitleOffsetControls
                label={subtitleOffsetLabel}
                onAdjust={onAdjustSubtitleOffset}
                stepSeconds={subtitleOffsetStepSeconds}
              />
            </div>

            {isPodcast ? (
              <div className="shrink-0 border-l border-border/80 px-2">
                <PodcastKeyboardControls
                  keymapMode={keymapMode}
                  onSetKeymapMode={onSetKeymapMode}
                  onToggleHotkeyHelp={onToggleHotkeyHelp}
                  showHotkeyHelp={showHotkeyHelp}
                />
              </div>
            ) : null}

            <div className="shrink-0 border-l border-border/80 pl-2">
              <CollocationControls>
                {collocationDifficultySwitch}
              </CollocationControls>
            </div>
          </div>

          {showSessionSettings ? (
            <div
              data-testid="session-controls-panel"
              className="flex flex-wrap items-center gap-y-2 border-t border-border pt-2 sm:hidden"
            >
              <div className="w-full">
                <SubtitleOffsetControls
                  label={subtitleOffsetLabel}
                  onAdjust={onAdjustSubtitleOffset}
                  stepSeconds={subtitleOffsetStepSeconds}
                />
              </div>
              {isPodcast ? (
                <div className="w-full">
                  <PodcastKeyboardControls
                    keymapMode={keymapMode}
                    onSetKeymapMode={onSetKeymapMode}
                    onToggleHotkeyHelp={onToggleHotkeyHelp}
                    showHotkeyHelp={showHotkeyHelp}
                  />
                </div>
              ) : null}
              <div className="w-full">
                <CollocationControls>
                  {collocationDifficultySwitch}
                </CollocationControls>
              </div>
            </div>
          ) : null}
        </div>

        {isPodcast && focusReplayNotice ? (
          <div className="font-mono text-[11px] uppercase tracking-wider text-action-primary-bg">
            {focusReplayNotice}
          </div>
        ) : null}
      </div>
    </section>
  );
}
