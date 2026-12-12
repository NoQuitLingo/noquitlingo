import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Gauge, Loader2, MessageCircle, Pause, Play, X } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useModalFocus } from "../../hooks/useModalFocus";
import CachedImage from "../CachedImage";
import {
  AudioPlayerListButton,
  DesktopAudioPlaybackControls,
  DesktopAudioProgressBar,
} from "../podcast/DesktopAudioPlayerControls";
import { MiniPlayerBloomSurface } from "../podcast/MiniPlayerBloomSurface";
import { BackChevronIcon, ForwardChevronIcon } from "../ui/DirectionalIcons";

export type NarrowAudioPlayerView = "menu" | "player";

type NarrowAudioTrack = {
  title: string;
  subtitle?: string | null;
  coverUrl: string | null | undefined;
  statusText?: string | null;
  progress: ComponentProps<typeof DesktopAudioProgressBar>;
  transport: Omit<
    ComponentProps<typeof DesktopAudioPlaybackControls>,
    "compact"
  >;
  list: Omit<ComponentProps<typeof AudioPlayerListButton>, "compact">;
  speed: {
    label: string;
    rate: number;
    options: readonly number[];
    onChange: (rate: number) => void;
  };
  onStop: () => void;
};

const PANEL_ANIMATION_MS = 200;
const RING_LENGTH = 2 * Math.PI * 22;
const BOTTOM_OFFSET =
  "calc(env(safe-area-inset-bottom,0px) + var(--app-mobile-bottom-nav-height, 0px) + 0.6rem)";
const ICON_BUTTON =
  "shrink-0 rounded-full p-1.5 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary";

export function NarrowAudioPlayer({
  track,
  actions,
  footer,
  overlay,
  onDismiss,
  initialOpen = false,
  initialView = "menu",
}: {
  track: NarrowAudioTrack | null;
  actions?: ReactNode;
  footer?: ReactNode;
  overlay?: ReactNode;
  onDismiss?: () => void;
  initialOpen?: boolean;
  initialView?: NarrowAudioPlayerView;
}) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(initialOpen);
  const [visible, setVisible] = useState(initialOpen);
  const [view, setView] = useState(initialView);
  const [speedOpen, setSpeedOpen] = useState(false);
  const bubble = useRef<HTMLButtonElement>(null);
  const viewEntry = useRef<HTMLButtonElement>(null);
  const speedButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const focusViewEntry = useRef(false);
  const playerView = Boolean(track && view === "player");
  const dismiss = useCallback(
    (focusBubble: boolean) => {
      restoreFocus.current = focusBubble;
      setOpen(false);
      setSpeedOpen(false);
      onDismiss?.();
    },
    [onDismiss],
  );
  const close = () => dismiss(true);
  const dialog = useModalFocus<HTMLDivElement>({
    open,
    onClose: () => {
      if (speedOpen) {
        setSpeedOpen(false);
        speedButton.current?.focus();
      } else close();
    },
  });

  useEffect(() => {
    if (open) return;
    if (restoreFocus.current) {
      restoreFocus.current = false;
      bubble.current?.focus({ preventScroll: true });
    }
    if (!visible) return;
    const timeout = window.setTimeout(
      () => setVisible(false),
      PANEL_ANIMATION_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [open, visible]);

  useEffect(() => {
    if (!open || !window.matchMedia) return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => {
      if (desktop.matches) dismiss(false);
    };
    closeOnDesktop();
    desktop.addEventListener?.("change", closeOnDesktop);
    return () => desktop.removeEventListener?.("change", closeOnDesktop);
  }, [dismiss, open]);

  useLayoutEffect(() => {
    if (focusViewEntry.current) {
      focusViewEntry.current = false;
      viewEntry.current?.focus({ preventScroll: true });
    }
  }, [playerView]);

  const showView = (next: NarrowAudioPlayerView) => {
    focusViewEntry.current = true;
    setView(next);
    setSpeedOpen(false);
    if (next === "menu") onDismiss?.();
  };

  const isPlaying = Boolean(track?.transport.isPlaying);
  const isLoading = Boolean(track?.transport.isLoading);
  const { currentTime = 0, duration = 0 } = track?.progress ?? {};
  const fraction =
    duration > 0 && Number.isFinite(duration) && Number.isFinite(currentTime)
      ? Math.max(0, Math.min(1, currentTime / duration))
      : 0;
  const statusText = track?.statusText;
  const quickActionDetail =
    statusText ||
    (isLoading
      ? t("podcast:player.status.loading")
      : track?.subtitle ||
        t(
          isPlaying
            ? "podcast:player.status.playing"
            : "podcast:player.status.paused",
        ));
  const quickActionsLabel = t("podcast:player.quickActions");
  const closeLabel = t("podcast:player.closeHub");
  const PlaybackIcon = isPlaying ? Pause : Play;

  return (
    <div
      className="fixed inset-x-3 z-[75] lg:hidden"
      style={{ bottom: BOTTOM_OFFSET }}
    >
      {open ? (
        <div aria-hidden="true" onClick={close} className="fixed inset-0" />
      ) : null}
      {visible ? (
        <div
          ref={dialog}
          id={id}
          role="dialog"
          tabIndex={-1}
          aria-modal={open || undefined}
          aria-hidden={!open}
          aria-label={playerView && track ? track.title : quickActionsLabel}
          inert={!open}
          className={`absolute inset-x-0 bottom-0 z-10 origin-bottom transition-all duration-200 ease-out motion-reduce:transition-none ${open ? "translate-y-0 scale-100 opacity-100" : "pointer-events-none translate-y-2 scale-95 opacity-0"}`}
        >
          <div
            key={playerView ? "player" : "menu"}
            className="relative animate-in rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl fade-in zoom-in-95 slide-in-from-bottom-2 duration-200 motion-reduce:animate-none"
          >
            <div
              className={`flex items-center justify-between rounded-t-2xl bg-surface-raised/70 px-3 py-1.5 ${playerView ? "" : "border-b border-border-default/70"}`}
            >
              {playerView ? (
                <button
                  ref={viewEntry}
                  type="button"
                  onClick={() => showView("menu")}
                  className="inline-flex items-center gap-1 rounded-full px-1.5 py-1 text-[10px] font-semibold text-text-muted transition hover:bg-surface-cardHover hover:text-text-primary"
                >
                  <BackChevronIcon className="h-3.5 w-3.5" />
                  {t("podcast:player.hub")}
                </button>
              ) : (
                <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                  {quickActionsLabel}
                </span>
              )}
              <button
                type="button"
                onClick={close}
                className={ICON_BUTTON}
                aria-label={closeLabel}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {playerView && track ? (
              <>
                <DesktopAudioProgressBar {...track.progress} />
                <MiniPlayerBloomSurface
                  artworkKey={track.coverUrl}
                  playing={isPlaying && !isLoading && !statusText && open}
                  className="flex flex-wrap items-center gap-2 rounded-b-2xl px-3 py-2.5"
                >
                  <div className="flex min-w-28 flex-1 items-center gap-2.5">
                    {track.coverUrl ? (
                      <CachedImage
                        src={track.coverUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        canvasReadable
                        data-mini-player-artwork
                        className="h-9 w-9 shrink-0 rounded-md border border-border-default object-cover"
                      />
                    ) : (
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border-default bg-surface-raised">
                        <Play className="h-4 w-4 text-action-primary-bg" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-text-primary">
                        {track.title}
                      </p>
                      {statusText ? (
                        <p
                          role="status"
                          className="break-words text-[11px] text-text-muted"
                        >
                          {statusText}
                        </p>
                      ) : (
                        <>
                          {track.subtitle ? (
                            <p className="truncate text-[11px] text-text-muted">
                              {track.subtitle}
                            </p>
                          ) : null}
                          <p className="text-[11px] text-text-muted">
                            {track.progress.formatTime(currentTime)} /{" "}
                            {track.progress.formatTime(duration)}
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <DesktopAudioPlaybackControls
                      {...track.transport}
                      compact
                    />
                    <AudioPlayerListButton
                      {...track.list}
                      compact
                      onOpen={() => {
                        setSpeedOpen(false);
                        track.list.onOpen();
                      }}
                    />
                    <div
                      className="relative"
                      onBlur={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget))
                          setSpeedOpen(false);
                      }}
                    >
                      <button
                        ref={speedButton}
                        type="button"
                        aria-label={track.speed.label}
                        aria-expanded={speedOpen}
                        onClick={() => setSpeedOpen((current) => !current)}
                        className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface-raised px-1.5 py-1 font-mono text-[10px] text-text-primary"
                      >
                        <Gauge className="h-3 w-3 text-action-primary-bg" />
                        <span>{track.speed.rate}x</span>
                      </button>
                      {speedOpen ? (
                        <div className="absolute bottom-full end-0 z-50 mb-2 min-w-[84px] overflow-hidden rounded-lg border border-border-default bg-surface-card shadow-xl">
                          {track.speed.options.map((rate) => (
                            <button
                              key={rate}
                              type="button"
                              aria-pressed={track.speed.rate === rate}
                              onClick={() => {
                                track.speed.onChange(rate);
                                setSpeedOpen(false);
                                speedButton.current?.focus();
                              }}
                              className={`w-full px-3 py-1.5 text-start font-mono text-xs ${track.speed.rate === rate ? "bg-action-primary-bg/20 text-action-primary-bg" : "text-text-primary hover:bg-surface-raisedHover"}`}
                            >
                              {rate}x
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    {actions}
                    <button
                      type="button"
                      onClick={() => {
                        track.onStop();
                        close();
                      }}
                      className={`${ICON_BUTTON} hover:text-status-error-fg`}
                      aria-label={t("podcast:player.close")}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </MiniPlayerBloomSurface>
                {footer}
              </>
            ) : track ? (
              <div className="p-3">
                <button
                  ref={viewEntry}
                  type="button"
                  onClick={() => showView("player")}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-border-default bg-surface-raised px-3 py-2.5 text-start transition hover:bg-surface-cardHover"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-canvas text-action-primary-bg">
                      <PlaybackIcon className="h-4 w-4 fill-current" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-semibold text-text-primary">
                        {track.title}
                      </span>
                      <span className="block truncate text-[10px] text-text-muted">
                        {quickActionDetail}
                      </span>
                    </span>
                  </span>
                  <ForwardChevronIcon className="h-4 w-4 shrink-0 text-text-muted" />
                </button>
              </div>
            ) : null}
          </div>
          {open && playerView ? overlay : null}
        </div>
      ) : null}
      <div
        inert={open}
        aria-hidden={open}
        className={`absolute bottom-0 end-0 z-20 transition-all duration-200 ease-out motion-reduce:transition-none ${open ? "pointer-events-none translate-y-1 scale-90 opacity-0" : "translate-y-0 scale-100 opacity-100"}`}
      >
        {statusText ? (
          <span
            role="status"
            className="absolute end-14 top-1/2 max-w-[calc(100vw-5rem)] -translate-y-1/2 truncate rounded-full border border-border-default bg-surface-card/95 px-2.5 py-1 text-[11px] font-medium text-text-muted shadow-lg backdrop-blur-xl"
          >
            {statusText}
          </span>
        ) : null}
        <button
          ref={bubble}
          type="button"
          onClick={() => {
            setView("menu");
            setVisible(true);
            setOpen(true);
          }}
          className={`relative inline-flex h-12 w-12 items-center justify-center rounded-full border border-border-default bg-surface-card/95 shadow-xl backdrop-blur-xl transition duration-200 hover:scale-[1.04] active:scale-95 ${track ? "ring-1 ring-action-primary-bg/25" : ""}`}
          aria-label={t("podcast:player.openQuickActions")}
          aria-controls={visible ? id : undefined}
          aria-expanded={open}
        >
          {track ? (
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
              viewBox="0 0 48 48"
              aria-hidden="true"
            >
              <circle
                cx="24"
                cy="24"
                r="22"
                fill="none"
                strokeWidth="2"
                stroke="var(--color-border-default)"
                opacity="0.5"
              />
              <circle
                cx="24"
                cy="24"
                r="22"
                fill="none"
                strokeWidth="2.5"
                stroke="rgb(var(--color-action-primary-bg-rgb))"
                strokeLinecap="round"
                strokeDasharray={`${fraction * RING_LENGTH} ${RING_LENGTH}`}
                className="transition-[stroke-dasharray] duration-150 motion-reduce:transition-none"
              />
            </svg>
          ) : null}
          {track?.coverUrl ? (
            <CachedImage
              src={track.coverUrl}
              alt=""
              referrerPolicy="no-referrer"
              className="relative z-10 h-10 w-10 rounded-full border border-border-default object-cover"
            />
          ) : (
            <span className="relative z-10 inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-raised text-action-primary-bg">
              {track ? (
                <PlaybackIcon className="h-4 w-4 fill-current" />
              ) : (
                <MessageCircle className="h-4 w-4" />
              )}
            </span>
          )}
          {isLoading ? (
            <span className="absolute -right-0.5 -top-0.5 z-10 inline-flex h-4 w-4 items-center justify-center rounded-full bg-action-primary-bg text-text-inverse shadow-lg">
              <Loader2 className="h-2.5 w-2.5 animate-spin motion-reduce:animate-none" />
            </span>
          ) : track ? (
            <span
              className={`absolute bottom-0.5 end-0.5 z-10 h-2.5 w-2.5 rounded-full ring-2 ring-surface-card ${isPlaying ? "animate-pulse bg-action-primary-bg motion-reduce:animate-none" : "bg-text-muted/80"}`}
            />
          ) : null}
        </button>
      </div>
    </div>
  );
}
