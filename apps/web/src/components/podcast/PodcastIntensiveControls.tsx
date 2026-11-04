import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  Bookmark,
  Check,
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
  const [imageFailed, setImageFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const gradient = COVER_GRADIENTS[hashSeed(seed) % COVER_GRADIENTS.length];

  useEffect(() => {
    setImageFailed(false);
    setImageLoaded(false);
  }, [artworkUrl]);

  return (
    <div
      aria-hidden="true"
      className={`relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br opacity-90 saturate-75 ${gradient}`}
    >
      <Waves className="h-1/3 w-1/3 text-surface-card/85" />
      <span className="absolute bottom-0.5 left-1 font-mono text-[7px] uppercase tracking-[0.14em] text-surface-card/90">
        {coverInitials(seed)}
      </span>
      {artworkUrl && !imageFailed ? (
        <PodcastArtworkImage
          src={artworkUrl}
          alt=""
          className={`absolute inset-0 h-full w-full object-cover transition-opacity ${
            imageLoaded ? "opacity-100" : "opacity-0"
          }`}
          onLoad={() => setImageLoaded(true)}
          onError={() => setImageFailed(true)}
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
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${focusRingClass} ${
        checked
          ? "border-action-primary-bg bg-action-primary-bg"
          : "border-border bg-surface-raised"
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-4 w-4 rounded-full bg-text-inverse shadow-soft transition-transform ${
          checked
            ? "ltr:translate-x-[1.35rem] rtl:-translate-x-[1.35rem]"
            : "ltr:translate-x-1 rtl:-translate-x-1"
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
      className={`inline-flex items-center overflow-hidden rounded-lg border border-border ${
        disabled ? "opacity-45" : ""
      }`}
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
            className={`h-8 min-w-9 border-e border-border px-2 font-mono text-[11px] last:border-e-0 ${focusRingClass} ${
              selected
                ? "bg-action-primary-bg text-text-inverse"
                : "bg-surface-card text-text-secondary hover:text-text-primary"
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
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div>
          <p className="text-sm font-semibold text-text-primary">
            {t("podcast:intensive.sessionTools")}
          </p>
          <p className="mt-0.5 text-[11px] text-text-muted">
            {t("podcast:intensive.settingsSavedHint")}
          </p>
        </div>
        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-text-muted">
          <Check className="h-3.5 w-3.5" />
          {t("podcast:intensive.saved")}
        </span>
      </div>

      <section
        data-session-tool-panel="replay"
        className="border-t border-border px-4 py-3"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-text-primary">
              {t("podcast:intensive.replayAfterMark")}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-text-muted">
              {t("podcast:intensive.replayDescription")}
            </p>
          </div>
          <PreferenceSwitch
            checked={replayEnabled}
            label={t("podcast:intensive.replayAfterMark")}
            onChange={onSetReplayEnabled}
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className={monoLabelClass}>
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
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-text-primary">
              {t("podcast:intensive.revealFinal")}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-text-muted">
              {t("podcast:intensive.revealDescription")}
            </p>
          </div>
          <PreferenceSwitch
            checked={revealContextOnFinalReplay}
            label={t("podcast:intensive.revealFinalA11y")}
            onChange={onSetRevealContextOnFinalReplay}
          />
        </div>
      </section>

      <section
        data-session-tool-panel="timing"
        className="border-t border-border px-4 py-3"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-text-primary">
              {t("podcast:intensive.subtitleTiming")}
            </p>
            <p className="mt-1 text-[11px] text-text-muted">
              {t("podcast:intensive.subtitleTimingStep")}
            </p>
          </div>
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
            className={`inline-flex items-center gap-2 rounded px-1 py-1 text-xs font-semibold text-text-primary transition-colors hover:text-action-primary-bg ${focusRingClass}`}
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
                className={`h-8 px-3 text-[10px] font-semibold capitalize ${focusRingClass} ${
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

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        menuContainerRef.current?.contains(target)
      ) {
        return;
      }
      onCloseMenu();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [menuOpen, onCloseMenu]);

  return (
    <header className="relative z-30 shrink-0 border-b border-border bg-surface-canvas/95 backdrop-blur-xl">
      <div className="mx-auto flex min-h-[3.75rem] max-w-6xl items-center gap-3 px-5 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={backLabel ?? t("podcast:intensive.backToEpisode")}
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary ${focusRingClass}`}
        >
          <BackArrowIcon className="h-4 w-4" />
        </button>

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
      </div>
    </header>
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
                ? "bg-action-primary-bg/10 text-action-primary-bg"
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
