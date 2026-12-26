import { useEffect, useRef, type ReactNode } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  Bookmark,
  Eye,
  EyeOff,
  Flag,
  Keyboard,
  LocateFixed,
  LoaderCircle,
  ScanLine,
  Minus,
  MoreHorizontal,
  Plus,
  Scissors,
  Waves,
} from "lucide-react";

import PodcastArtworkImage from "./PodcastArtworkImage";
import { BackArrowIcon } from "../ui/DirectionalIcons";

export type PodcastTranscriptVisibility = "show" | "mask";
export type PodcastKeymapMode = "standard" | "vim";

const focusRingClass =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas";
const monoLabelClass =
  "font-mono text-[10px] uppercase tracking-[0.2em] text-text-muted";

function coverInitials(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

function hashSeed(input: string): number {
  let hash = 0;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) >>> 0;
  }
  return hash;
}

const COVER_GRADIENTS = [
  "from-action-primary-bg/85 via-action-primary-bg/45 to-surface-raised",
  "from-status-success-fg/75 via-action-primary-bg/35 to-surface-raised",
  "from-status-warning-fg/75 via-action-primary-bg/35 to-surface-raised",
  "from-text-primary/75 via-action-primary-bg/45 to-surface-raised",
] as const;

function PodcastCoverArtwork({
  seed,
  artworkUrl,
}: {
  seed: string;
  artworkUrl?: string;
}) {
  const gradient = COVER_GRADIENTS[hashSeed(seed) % COVER_GRADIENTS.length];

  return (
    <div
      aria-hidden="true"
      className={`relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br opacity-90 saturate-75 ${gradient}`}
    >
      <Waves className="h-1/3 w-1/3 text-surface-card/85" />
      <span className="absolute bottom-0.5 left-1 font-mono text-[7px] uppercase tracking-[0.14em] text-surface-card/90">
        {coverInitials(seed)}
      </span>
      {artworkUrl ? (
        <PodcastArtworkImage
          src={artworkUrl}
          alt=""
          loading="eager"
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
    </div>
  );
}

function PreferenceSwitch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full border px-[3px] transition-colors ${focusRingClass} ${
        checked
          ? "border-action-primary-bg bg-action-primary-bg"
          : "border-border-strong bg-surface-subtle hover:border-border-hover"
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-4 w-4 rounded-full transition-[transform,background-color] motion-reduce:transition-none ${
          checked
            ? "bg-action-primary-fg ltr:translate-x-5 rtl:-translate-x-5"
            : "bg-text-muted"
        }`}
      />
    </button>
  );
}

function ReplayCountControl({
  disabled,
  value,
  onChange,
}: {
  disabled: boolean;
  value: number;
  onChange: (value: number) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t("podcast:intensive.replayCount")}
      aria-disabled={disabled}
      className="inline-flex items-center overflow-hidden rounded-lg border border-border"
    >
      {[1, 2, 3, 4, 5].map((count) => {
        const selected = value === count;
        return (
          <button
            key={count}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => onChange(count)}
            className={`h-8 min-w-9 border-e border-border px-2 font-mono text-[11px] last:border-e-0 disabled:cursor-not-allowed ${focusRingClass} ${
              selected
                ? "bg-action-primary-bg text-text-inverse disabled:bg-border-strong disabled:text-text-secondary"
                : "bg-surface-card text-text-secondary enabled:hover:text-text-primary disabled:bg-surface-subtle disabled:text-text-disabled"
            }`}
          >
            ×{count}
          </button>
        );
      })}
    </div>
  );
}

interface PodcastSessionToolsPanelProps {
  wordFocus?: { enabled: boolean; onChange: (enabled: boolean) => void };
  replayEnabled: boolean;
  replayCount: number;
  revealContextOnFinalReplay: boolean;
  subtitleOffsetLabel: string;
  keymapMode: PodcastKeymapMode;
  onSetReplayEnabled: (enabled: boolean) => void;
  onSetReplayCount: (count: number) => void;
  onSetRevealContextOnFinalReplay: (enabled: boolean) => void;
  onAdjustSubtitleOffset: (delta: number) => void;
  onResetSubtitleOffset: () => void;
  onAlignSubtitles?: () => void;
  alignmentBusy?: boolean;
  onSetKeymapMode: (mode: PodcastKeymapMode) => void;
  onOpenShortcutMap: () => void;
}

function PodcastSessionToolsPanel({
  wordFocus,
  replayEnabled,
  replayCount,
  revealContextOnFinalReplay,
  subtitleOffsetLabel,
  keymapMode,
  onSetReplayEnabled,
  onSetReplayCount,
  onSetRevealContextOnFinalReplay,
  onAdjustSubtitleOffset,
  onResetSubtitleOffset,
  onAlignSubtitles,
  alignmentBusy = false,
  onSetKeymapMode,
  onOpenShortcutMap,
}: PodcastSessionToolsPanelProps) {
  const { t } = useI18n();
  const shortcutTitle = (action: string, shortcut: string) =>
    t("player:hotkeys.shortcutHint", { action, shortcut });

  return (
    <div
      role="menu"
      aria-label={t("podcast:intensive.sessionTools")}
      data-session-tools-panel="true"
      className="absolute end-0 top-full z-40 mt-2 max-h-[calc(100dvh-5.5rem)] w-[22rem] overflow-y-auto rounded-xl border border-border bg-surface-card shadow-soft"
    >
      <div className="px-4 py-3">
        <p className="text-sm text-text-primary">
          {t("podcast:intensive.sessionTools")}
        </p>
      </div>

      <section
        data-session-tool-panel="replay"
        className="border-t border-border px-4 py-3"
      >
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs text-text-primary">
            {t("podcast:intensive.replayAfterMark")}
          </p>
          <PreferenceSwitch
            checked={replayEnabled}
            label={t("podcast:intensive.replayAfterMark")}
            onChange={onSetReplayEnabled}
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-[11px] text-text-secondary">
            {t("podcast:intensive.totalPlays")}
          </span>
          <ReplayCountControl
            disabled={!replayEnabled}
            value={replayCount}
            onChange={onSetReplayCount}
          />
        </div>
      </section>

      <section
        data-session-tool-panel="reveal"
        className="border-t border-border px-4 py-3"
      >
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs text-text-primary">
            {t("podcast:intensive.revealFinal")}
          </p>
          <PreferenceSwitch
            checked={revealContextOnFinalReplay}
            label={t("podcast:intensive.revealFinalA11y")}
            onChange={onSetRevealContextOnFinalReplay}
          />
        </div>
      </section>

      {wordFocus ? (
        <section
          data-session-tool-panel="word-focus"
          className="flex items-center justify-between gap-4 border-t border-border px-4 py-3"
        >
          <p className="text-xs text-text-primary">
            {t("player:session.highlightSpokenWords")}
          </p>
          <PreferenceSwitch
            checked={wordFocus.enabled}
            label={t("player:session.highlightSpokenWords")}
            onChange={wordFocus.onChange}
          />
        </section>
      ) : null}

      <section
        data-session-tool-panel="timing"
        className="border-t border-border px-4 py-3"
      >
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-text-primary">
            {t("podcast:intensive.subtitleTiming")}
          </p>
          <div className="inline-flex items-center overflow-hidden rounded-lg border border-border">
            <button
              type="button"
              aria-label={t("podcast:intensive.decreaseSubtitleOffset")}
              title={shortcutTitle(
                t("podcast:intensive.decreaseSubtitleOffset"),
                "[",
              )}
              onClick={() => onAdjustSubtitleOffset(-0.25)}
              className={`inline-flex h-8 w-8 items-center justify-center border-e border-border text-text-secondary hover:text-text-primary ${focusRingClass}`}
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t("podcast:intensive.resetSubtitleOffset")}
              title={shortcutTitle(
                t("podcast:intensive.resetSubtitleOffset"),
                "\\",
              )}
              onClick={onResetSubtitleOffset}
              className={`h-8 w-16 font-mono text-[10px] tabular-nums text-text-primary ${focusRingClass}`}
            >
              {subtitleOffsetLabel}
            </button>
            <button
              type="button"
              aria-label={t("podcast:intensive.increaseSubtitleOffset")}
              title={shortcutTitle(
                t("podcast:intensive.increaseSubtitleOffset"),
                "]",
              )}
              onClick={() => onAdjustSubtitleOffset(0.25)}
              className={`inline-flex h-8 w-8 items-center justify-center border-s border-border text-text-secondary hover:text-text-primary ${focusRingClass}`}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            {onAlignSubtitles ? (
              <button
                type="button"
                onClick={onAlignSubtitles}
                disabled={alignmentBusy}
                aria-busy={alignmentBusy}
                aria-label={t("player:alignment.action")}
                title={t(
                  alignmentBusy
                    ? "player:alignment.busy"
                    : "player:alignment.action",
                )}
                className={`inline-flex h-8 w-8 items-center justify-center border-s border-border text-text-secondary hover:text-action-primary-bg disabled:opacity-60 ${focusRingClass}`}
              >
                {alignmentBusy ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <ScanLine className="h-4 w-4" />
                )}
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <section
        data-session-tool-panel="shortcuts"
        className="border-t border-border px-4 py-3"
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onOpenShortcutMap}
            aria-label={t("podcast:intensive.shortcutMap")}
            title={shortcutTitle(t("podcast:intensive.shortcutMap"), "?")}
            className={`inline-flex items-center gap-2 rounded px-1 py-1 text-xs text-text-primary transition-colors hover:text-action-primary-bg ${focusRingClass}`}
          >
            <Keyboard className="h-3.5 w-3.5 text-text-muted" />
            {t("podcast:intensive.shortcutMap")}
          </button>
          <div
            role="group"
            aria-label={t("podcast:intensive.shortcutMap")}
            className="inline-flex overflow-hidden rounded-lg border border-border"
          >
            {(["standard", "vim"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={keymapMode === mode}
                onClick={() => onSetKeymapMode(mode)}
                className={`h-8 px-3 text-[10px] capitalize ${focusRingClass} ${
                  keymapMode === mode
                    ? "bg-action-primary-bg text-text-inverse"
                    : "bg-surface-card text-text-secondary hover:text-text-primary"
                }`}
              >
                {t(`podcast:intensive.keymap.${mode}`)}
              </button>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

export interface PodcastIntensiveHeaderProps extends PodcastSessionToolsPanelProps {
  title: string;
  feedTitle: string;
  artworkUrl?: string;
  backLabel?: string;
  navigationActions?: ReactNode;
  menuOpen: boolean;
  transcriptVisibility: PodcastTranscriptVisibility;
  onBack: () => void;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onTranscriptVisibilityChange: (
    visibility: PodcastTranscriptVisibility,
  ) => void;
}

export function PodcastIntensiveHeaderFrame({
  backLabel,
  onBack,
  children,
}: {
  backLabel: string;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="relative z-30 shrink-0 border-b border-border bg-surface-canvas/95 backdrop-blur-xl">
      <div className="mx-auto flex min-h-[3.75rem] max-w-6xl items-center gap-3 px-5 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={backLabel}
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary ${focusRingClass}`}
        >
          <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
        </button>
        {children}
      </div>
    </header>
  );
}

export function PodcastIntensiveHeader({
  title,
  feedTitle,
  artworkUrl,
  backLabel,
  navigationActions,
  menuOpen,
  transcriptVisibility,
  onBack,
  onToggleMenu,
  onCloseMenu,
  onOpenShortcutMap,
  onTranscriptVisibilityChange,
  ...sessionToolsProps
}: PodcastIntensiveHeaderProps) {
  const { t } = useI18n();
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const dismissOutside = (event: PointerEvent | FocusEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        menuContainerRef.current?.contains(target)
      ) {
        return;
      }
      onCloseMenu();
    };

    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [menuOpen, onCloseMenu]);

  return (
    <PodcastIntensiveHeaderFrame
      onBack={onBack}
      backLabel={backLabel ?? t("podcast:intensive.backToEpisode")}
    >
      <PodcastCoverArtwork seed={feedTitle} artworkUrl={artworkUrl} />

      <div className="min-w-0 flex-1">
        <p className={`truncate ${monoLabelClass}`}>{feedTitle}</p>
        <h1 className="truncate font-sans text-sm font-semibold text-text-primary">
          {title}
        </h1>
      </div>

      {navigationActions}
      <PodcastTranscriptVisibilityControl
        value={transcriptVisibility}
        onChange={onTranscriptVisibilityChange}
      />

      <div ref={menuContainerRef} className="relative shrink-0">
        <button
          type="button"
          onClick={onToggleMenu}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          aria-label={t("podcast:intensive.sessionTools")}
          title={t("podcast:intensive.sessionTools")}
          className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary ${focusRingClass}`}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
        {menuOpen ? (
          <PodcastSessionToolsPanel
            {...sessionToolsProps}
            onOpenShortcutMap={() => {
              onCloseMenu();
              onOpenShortcutMap();
            }}
          />
        ) : null}
      </div>
    </PodcastIntensiveHeaderFrame>
  );
}

export function PodcastTranscriptVisibilityControl({
  value,
  onChange,
}: {
  value: PodcastTranscriptVisibility;
  onChange: (value: PodcastTranscriptVisibility) => void;
}) {
  const { t } = useI18n();
  const nextValue: PodcastTranscriptVisibility =
    value === "mask" ? "show" : "mask";
  const buttonLabel = t(`podcast:intensive.visibility.${nextValue}`);
  const actionLabel = t(`podcast:intensive.visibilityAction.${nextValue}`);

  return (
    <button
      type="button"
      aria-label={actionLabel}
      title={actionLabel}
      onClick={() => onChange(nextValue)}
      className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface-card px-3 text-[10px] font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/45 hover:bg-surface-raisedHover hover:text-text-primary ${focusRingClass}`}
    >
      {nextValue === "show" ? (
        <Eye className="h-3 w-3" />
      ) : (
        <EyeOff className="h-3 w-3" />
      )}
      {buttonLabel}
    </button>
  );
}

export interface PodcastTranscriptActionDockProps {
  unclearCount: number;
  bookmarked: boolean;
  clipped: boolean;
  onMark: () => void;
  onToggleBookmark: () => void;
  onToggleClip?: () => void;
  onReturnToPlaying?: () => void;
}

export function PodcastTranscriptActionDock({
  unclearCount,
  bookmarked,
  clipped,
  onMark,
  onToggleBookmark,
  onToggleClip,
  onReturnToPlaying,
}: PodcastTranscriptActionDockProps) {
  const { formatter, t } = useI18n();
  const secondaryClass = `inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-medium transition-colors ${focusRingClass}`;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
      <div
        data-transcript-action-dock="true"
        className="pointer-events-auto inline-flex flex-nowrap items-center gap-1 rounded-xl border border-border bg-surface-card p-1.5 shadow-soft"
      >
        <button
          type="button"
          onClick={onMark}
          aria-label={t("podcast:intensive.markUnclear")}
          title={t("podcast:intensive.markUnclear")}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg bg-action-primary-bg px-3 text-[11px] font-semibold text-text-inverse transition-colors hover:bg-action-primary-bg/90 ${focusRingClass}`}
        >
          <Flag className="h-3.5 w-3.5" />
          {t("podcast:intensive.mark")}
          <span className="font-mono text-[9px] opacity-70">M</span>
        </button>
        <button
          type="button"
          onClick={onToggleBookmark}
          aria-label={t(
            bookmarked
              ? "podcast:intensive.removeSavedSentence"
              : "podcast:intensive.saveSentence",
          )}
          title={t(
            bookmarked
              ? "podcast:intensive.removeSavedSentence"
              : "podcast:intensive.saveSentence",
          )}
          aria-pressed={bookmarked}
          className={`${secondaryClass} ${
            bookmarked
              ? "text-action-primary-bg"
              : "text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary"
          }`}
        >
          <Bookmark
            className={`h-3.5 w-3.5 ${bookmarked ? "fill-current" : ""}`}
          />
          {t("podcast:intensive.save")}
        </button>
        {onToggleClip ? (
          <button
            type="button"
            onClick={onToggleClip}
            aria-label={t(
              clipped
                ? "podcast:intensive.removeClip"
                : "podcast:intensive.clipMoment",
            )}
            title={t(
              clipped
                ? "podcast:intensive.removeClip"
                : "podcast:intensive.clipMoment",
            )}
            aria-pressed={clipped}
            className={`${secondaryClass} ${
              clipped
                ? "text-action-primary-bg"
                : "text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary"
            }`}
          >
            <Scissors className="h-3.5 w-3.5" />
            {t("podcast:intensive.clip")}
          </button>
        ) : null}
        {onReturnToPlaying ? (
          <button
            type="button"
            onClick={onReturnToPlaying}
            aria-label={t("player:actions.backToPlaying")}
            aria-keyshortcuts="F"
            title={t("player:hotkeys.shortcutHint", {
              action: t("player:actions.backToPlaying"),
              shortcut: "F",
            })}
            className={`${secondaryClass} text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary`}
          >
            <LocateFixed aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        ) : null}
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        <span className="whitespace-nowrap px-2 font-mono text-[9px] uppercase tracking-[0.16em] text-text-muted">
          {t("podcast:intensive.flagged", {
            count: unclearCount,
            formattedCount: formatter.formatNumber(unclearCount),
          })}
        </span>
      </div>
    </div>
  );
}
