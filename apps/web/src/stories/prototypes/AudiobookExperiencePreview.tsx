// Review-only shell. No routes, network, media engine, or persistent state.
// Podcast listening conventions, with book/chapter navigation; Intensive reuses real UI.
import { useState } from "react";
import {
  BookOpen,
  Check,
  CheckCheck,
  Download,
  FileText,
  List,
  Eye,
  Headphones,
  ListMusic,
  Loader2,
  Trash2,
  Pause,
  Play,
  RotateCw,
  Rss,
  WifiOff,
  X,
} from "lucide-react";
import { Badge, Button, Dialog, Input } from "../../components/ui";
import {
  DesktopAudioPlayerBarLayout,
  DesktopAudioPlaybackControls,
  DesktopAudioSpeedControl,
} from "../../components/podcast/DesktopAudioPlayerControls";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import { AudiobookIntensivePreview } from "./AudiobookIntensivePreview";
import audiobookCover from "./assets/huckleberry-finn.jpg";

export type PreviewScreen =
  "library" | "subscribe" | "book" | "downloads" | "intensive";
export type TranscriptState =
  "missing" | "generating" | "ready" | "failed" | "mismatch";
export interface AudiobookPreviewProps {
  initialScreen?: PreviewScreen;
  initialTranscript?: TranscriptState;
  offline?: boolean;
  initialSheet?: "chapters";
  initialConfirmation?: "remove" | "unsubscribe";
  initialDownloadFailure?: boolean;
}
const title = "Adventures of Huckleberry Finn";
const feed =
  "https://www.loyalbooks.com/book/adventures-of-huckleberry-finn-by-mark-twain/feed";
const names = [
  "Civilizing Huck",
  "Our Gang",
  "We Ambuscade the A-rabs",
  "The Hair-ball Oracle",
  "Pap Starts In",
  "Pap Struggles with the Death Angel",
];
const chapters = Array.from({ length: 43 }, (_, i) => ({
  number: i + 1,
  title: names[i] ?? `Chapter ${String(i + 1).padStart(2, "0")}`,
}));
const time = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
function Cover({ className = "h-16 w-16" }: { className?: string }) {
  return (
    <img
      src={audiobookCover}
      alt={`${title} cover`}
      width={1400}
      height={1400}
      className={`shrink-0 rounded-md border border-border-default object-contain shadow-soft ${className}`}
    />
  );
}

export function AudiobookExperiencePreview({
  initialScreen = "library",
  initialTranscript = "ready",
  offline = false,
  initialSheet,
  initialConfirmation,
  initialDownloadFailure = false,
}: AudiobookPreviewProps) {
  const [screen, setScreen] = useState<PreviewScreen>(initialScreen);
  const [sheet, setSheet] = useState(initialSheet);
  const [confirmation, setConfirmation] = useState(initialConfirmation);
  const [chapter, setChapter] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [hasPlayer, setHasPlayer] = useState(initialScreen !== "subscribe");
  const [returnScreen, setReturnScreen] = useState<PreviewScreen>("library");
  const [transcriptJob, setTranscriptJob] = useState<number | null>(
    initialTranscript === "generating" ? 1 : null,
  );
  const [position, setPosition] = useState(
    initialScreen === "subscribe" ? 0 : 272,
  );
  const [speed, setSpeed] = useState(1);
  const [speedExpanded, setSpeedExpanded] = useState(false);
  const [transcripts, setTranscripts] = useState<
    Record<number, TranscriptState>
  >({
    1: initialTranscript === "mismatch" ? "missing" : initialTranscript,
    2: "ready",
    3: "ready",
  });
  const [downloaded, setDownloaded] = useState(
    new Set(initialScreen === "subscribe" ? [] : [1, 2, 3]),
  );
  const [pending, setPending] = useState<number[]>([]);
  const [failedDownloads, setFailedDownloads] = useState(
    new Set(initialDownloadFailure ? [4, 5, 6] : []),
  );
  const [subscribed, setSubscribed] = useState(initialScreen !== "subscribe");
  const [url, setUrl] = useState(feed);
  const [preview, setPreview] = useState(false);
  const [deviceOnly, setDeviceOnly] = useState(offline);
  const [notice, setNotice] = useState("");
  const playable = !offline || downloaded.has(chapter);
  const current = chapters[chapter - 1];
  const go = (next: PreviewScreen) => {
    setScreen(next);
    setSheet(undefined);
    setConfirmation(undefined);
    setNotice("");
    setSpeedExpanded(false);
  };
  const startPlayback = () => {
    setHasPlayer(true);
    setPlaying(true);
  };
  const transcriptLabel = (state: TranscriptState) =>
    state === "ready"
      ? "Intensive Listening"
      : state === "generating"
        ? "Transcribing…"
        : state === "failed"
          ? "Retry transcript"
          : "Generate transcript";
  const handleTranscriptAction = (number: number) => {
    if (transcripts[number] === "ready") {
      if (offline && !downloaded.has(number)) return;
      if (screen !== "intensive") setReturnScreen(screen);
      setChapter(number);
      if (number !== chapter) setPosition(0);
      setPlaying(false);
      setHasPlayer(true);
      go("intensive");
    } else {
      setTranscriptJob(number);
      setTranscripts((items) => ({ ...items, [number]: "generating" }));
    }
  };
  const openChapter = (number: number) => {
    if (offline && !downloaded.has(number)) {
      setSheet(undefined);
      setNotice(
        "This chapter isn’t downloaded. Choose a downloaded chapter, or reconnect to get it.",
      );
      return;
    }
    if (screen === "intensive") {
      if (transcripts[number] === "ready") handleTranscriptAction(number);
      return;
    }
    setChapter(number);
    setPosition(0);
    startPlayback();
    setSheet(undefined);
    setNotice("");
  };
  const startDownload = (numbers: number[], showDownloads = true) => {
    setPending((items) => [
      ...new Set([...items, ...numbers.filter((n) => !downloaded.has(n))]),
    ]);
    setFailedDownloads(
      (items) =>
        new Set([...items].filter((number) => !numbers.includes(number))),
    );
    if (showDownloads) go("downloads");
  };
  const chapterList = (
    <div className="divide-y divide-border-subtle">
      {chapters.map((item) => (
        <div
          key={item.number}
          role="group"
          aria-label={`Chapter ${item.number}`}
          className={`grid grid-cols-1 items-center gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] ${item.number === chapter ? "bg-surface-subtle" : ""}`}
        >
          <button
            type="button"
            className="flex min-h-11 min-w-[180px] flex-1 items-center gap-3 rounded-lg text-start focus-visible:outline focus-visible:outline-2"
            aria-label={`${screen === "intensive" ? "Study" : "Play"} chapter ${item.number}: ${item.title}`}
            disabled={
              screen === "intensive" && transcripts[item.number] !== "ready"
            }
            onClick={() => openChapter(item.number)}
            aria-current={item.number === chapter ? "true" : undefined}
          >
            <span className="w-6 shrink-0 font-mono text-xs text-text-muted">
              {item.number === chapter && playing ? (
                <Pause size={16} />
              ) : (
                <Play size={16} />
              )}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium">
                {String(item.number).padStart(2, "0")} · {item.title}
              </span>
              <span className="mt-1 block text-xs text-text-secondary">
                {downloaded.has(item.number)
                  ? "Downloaded"
                  : pending.includes(item.number)
                    ? "Waiting to download"
                    : failedDownloads.has(item.number)
                      ? "Download failed"
                      : "Not downloaded"}
                {transcripts[item.number] === "ready"
                  ? " · Transcript ready"
                  : transcripts[item.number] === "failed"
                    ? " · Transcript failed; audio available"
                    : ""}
              </span>
            </span>
          </button>
          <div className="grid grid-cols-[2.25rem_12rem] items-center justify-self-end gap-2">
            {downloaded.has(item.number) ? (
              <span
                className="flex h-9 w-9 items-center justify-center"
                role="img"
                aria-label="Downloaded"
                title="Downloaded"
              >
                <Check size={17} className="text-status-success-fg" />
              </span>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                disabled={offline || pending.includes(item.number)}
                aria-label={
                  failedDownloads.has(item.number)
                    ? `Retry download for chapter ${item.number}`
                    : `Download chapter ${item.number}`
                }
                title={
                  failedDownloads.has(item.number)
                    ? "Retry download"
                    : "Download chapter"
                }
                onClick={() => startDownload([item.number], false)}
              >
                {failedDownloads.has(item.number) ? (
                  <RotateCw size={17} />
                ) : (
                  <Download size={17} />
                )}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              fullWidth
              icon={
                transcripts[item.number] === "ready"
                  ? Headphones
                  : transcripts[item.number] === "generating"
                    ? Loader2
                    : FileText
              }
              aria-label={`${transcriptLabel(transcripts[item.number] ?? "missing")} for chapter ${item.number}`}
              disabled={
                transcripts[item.number] === "generating" ||
                (transcripts[item.number] !== "ready" &&
                  transcriptJob !== null) ||
                (offline &&
                  (transcripts[item.number] !== "ready" ||
                    !downloaded.has(item.number)))
              }
              onClick={() => handleTranscriptAction(item.number)}
            >
              {transcriptLabel(transcripts[item.number] ?? "missing")}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div
      className="flex h-[calc(100dvh-var(--lumoralingo-titlebar-height,0px))] min-h-[600px] flex-col bg-surface-canvas font-sans text-text-primary"
      onKeyDown={(event) => {
        if (event.key === "Escape") setConfirmation(undefined);
      }}
    >
      {screen !== "intensive" && (
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-5 py-3 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              aria-label={
                screen === "downloads"
                  ? "Back to audiobook"
                  : "Back to audio library"
              }
              onClick={() => go(screen === "downloads" ? "book" : "library")}
            >
              <BackArrowIcon size={20} />
            </Button>
            <h1 className="text-sm font-medium">
              {screen === "library"
                ? "Audiobooks"
                : screen === "subscribe"
                  ? "Subscribe via RSS"
                  : screen === "downloads"
                    ? "Downloads"
                    : screen === "book"
                      ? "Audiobook details"
                      : "Now playing"}
            </h1>
          </div>
          <div className="flex items-center gap-2">
            {offline && (
              <Badge>
                <WifiOff size={13} className="me-1 inline" />
                Offline
              </Badge>
            )}
          </div>
        </header>
      )}
      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-border-default bg-surface-subtle px-6 py-3 text-sm"
        >
          <span>{notice}</span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Dismiss notice"
            title="Dismiss notice"
            onClick={() => setNotice("")}
          >
            <X size={16} />
          </Button>
        </div>
      )}
      {screen === "intensive" ? (
        <div className="min-h-0 flex-1">
          <AudiobookIntensivePreview
            key={chapter}
            chapter={chapter}
            chapterTitle={current.title}
            onOpenChapters={() => setSheet("chapters")}
            onBack={() => go(returnScreen)}
          />
        </div>
      ) : (
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
          {screen === "library" && (
            <div className="mx-auto max-w-5xl space-y-6 p-6 sm:p-10">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-2xl font-semibold">Audiobooks</h2>
                <Button
                  icon={Rss}
                  disabled={offline}
                  onClick={() => go("subscribe")}
                >
                  Subscribe via RSS
                </Button>
              </div>
              <div className="flex gap-2">
                <Button
                  variant={!deviceOnly ? "primary" : "ghost"}
                  icon={BookOpen}
                  onClick={() => setDeviceOnly(false)}
                >
                  All books
                </Button>
                <Button
                  variant={deviceOnly ? "primary" : "ghost"}
                  icon={Download}
                  onClick={() => setDeviceOnly(true)}
                >
                  On this device
                </Button>
              </div>
              {(deviceOnly ? downloaded.size > 0 : subscribed) ? (
                <div className="flex items-center gap-5 rounded-xl border border-border-default bg-surface-card p-5">
                  <Cover className="h-20 w-20 sm:h-24 sm:w-24" />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      className="flex items-center gap-2 text-start text-lg font-semibold hover:underline"
                      onClick={() => go("book")}
                    >
                      <BookOpen size={18} className="shrink-0" />
                      {title}
                    </button>
                    <p className="mt-1 text-sm text-text-secondary">
                      Mark Twain · Loyal Books · RSS
                      {subscribed ? "" : " · Not subscribed"}
                    </p>
                    <p className="mt-3 text-xs text-text-secondary">
                      Chapter {chapter} · {time(position)} · {downloaded.size}{" "}
                      chapters downloaded
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        size="icon"
                        disabled={!playable}
                        aria-label={
                          playing ? "Pause audiobook" : "Continue listening"
                        }
                        title={playing ? "Pause" : "Continue listening"}
                        onClick={() =>
                          playing ? setPlaying(false) : startPlayback()
                        }
                      >
                        {playing ? <Pause size={18} /> : <Play size={18} />}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-border-strong p-8 text-center text-text-secondary">
                  {deviceOnly
                    ? "No chapters downloaded on this device."
                    : "Subscribe to an audiobook to add it to your library."}
                </p>
              )}
              {offline && (
                <p className="text-sm text-text-secondary">
                  Your downloaded chapters are ready to play. No sign-in needed.
                </p>
              )}
            </div>
          )}
          {screen === "subscribe" && (
            <div className="mx-auto max-w-2xl space-y-5 px-6 py-8">
              <h2 className="text-2xl font-semibold">Add an audiobook feed</h2>
              <p className="text-sm leading-6 text-text-secondary">
                Paste a public RSS feed to preview the book and chapter order.
              </p>
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  setPreview(true);
                }}
              >
                <label
                  htmlFor="audiobook-rss"
                  className="block text-sm font-medium"
                >
                  Audiobook RSS URL
                </label>
                <Input
                  id="audiobook-rss"
                  type="url"
                  value={url}
                  required
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setPreview(false);
                  }}
                />
                <Button type="submit" icon={Eye} disabled={offline || !url}>
                  Preview audiobook
                </Button>
              </form>
              {preview && (
                <section className="space-y-4 rounded-xl border border-border-default p-5">
                  <div className="flex gap-4">
                    <Cover />
                    <div>
                      <h3 className="text-lg font-semibold">{title}</h3>
                      <p className="mt-1 text-sm text-text-secondary">
                        Mark Twain · Loyal Books · English · 43 chapters
                      </p>
                    </div>
                  </div>
                  <p className="text-sm text-text-secondary">
                    Publisher’s chapter order · total duration not confirmed
                  </p>
                  <ol className="space-y-2 border-y border-border-subtle py-4 text-sm">
                    {chapters.slice(0, 3).map((v) => (
                      <li key={v.number}>
                        {v.number}. {v.title}
                      </li>
                    ))}
                  </ol>
                  <p className="text-sm text-text-secondary">
                    Subscribing adds this book to your library. No audio is
                    downloaded and no transcript is generated.
                  </p>
                  <Button
                    fullWidth
                    icon={subscribed ? BookOpen : Rss}
                    onClick={() => {
                      setSubscribed(true);
                      go("book");
                    }}
                  >
                    {subscribed ? "Open audiobook" : "Subscribe"}
                  </Button>
                  <p className="text-xs text-text-muted">
                    Review fixture: any URL previews this sample book.
                  </p>
                </section>
              )}
            </div>
          )}
          {screen === "book" && (
            <div className="mx-auto max-w-3xl space-y-6 p-6 sm:p-8">
              <div className="flex gap-5">
                <Cover className="h-24 w-24 sm:h-32 sm:w-32" />
                <div>
                  <h2 className="text-2xl font-semibold">{title}</h2>
                  <p className="mt-2 text-sm text-text-secondary">
                    Mark Twain · English · 43 chapters
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <p className="text-xs text-text-muted">Loyal Books · RSS</p>
                    <div
                      className="relative flex items-center"
                      onBlur={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget))
                          setConfirmation(undefined);
                      }}
                    >
                      <Button
                        variant={
                          confirmation === "unsubscribe" ? "danger" : "outline"
                        }
                        size="sm"
                        icon={
                          confirmation === "unsubscribe"
                            ? CheckCheck
                            : subscribed
                              ? Check
                              : Rss
                        }
                        disabled={offline}
                        aria-label={
                          confirmation === "unsubscribe"
                            ? "Confirm unsubscribe"
                            : subscribed
                              ? "Unsubscribe from audiobook"
                              : "Subscribe to audiobook"
                        }
                        aria-describedby={
                          confirmation === "unsubscribe"
                            ? "unsubscribe-scope"
                            : undefined
                        }
                        title={
                          confirmation === "unsubscribe"
                            ? "Click again to unsubscribe"
                            : subscribed
                              ? "Unsubscribe from this audiobook"
                              : "Subscribe to this audiobook"
                        }
                        onClick={() => {
                          if (!subscribed) setSubscribed(true);
                          else if (confirmation !== "unsubscribe")
                            setConfirmation("unsubscribe");
                          else {
                            setSubscribed(false);
                            setDeviceOnly(true);
                            go("library");
                          }
                        }}
                      >
                        <span className="relative">
                          <span aria-hidden="true" className="invisible">
                            Subscribed
                          </span>
                          <span className="absolute inset-0 text-center">
                            {confirmation === "unsubscribe"
                              ? "Confirm"
                              : subscribed
                                ? "Subscribed"
                                : "Subscribe"}
                          </span>
                        </span>
                      </Button>
                      {confirmation === "unsubscribe" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="absolute start-full top-0 ms-2 w-8 !px-0"
                          aria-label="Cancel unsubscribe"
                          title="Cancel"
                          onClick={() => setConfirmation(undefined)}
                        >
                          <X size={16} />
                        </Button>
                      )}
                      {confirmation === "unsubscribe" && (
                        <p
                          id="unsubscribe-scope"
                          role="status"
                          className="pointer-events-none absolute start-0 top-full z-20 mt-2 w-72 rounded-lg border border-border-default bg-surface-card p-3 text-xs leading-5 text-text-secondary shadow-float"
                        >
                          Unsubscribe from “{title}”? Feed updates stop.
                          Downloads, progress, and learning history stay.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="icon"
                  disabled={!playable}
                  aria-label={
                    playing
                      ? "Pause audiobook"
                      : position > 0
                        ? "Continue listening"
                        : "Start listening"
                  }
                  title={playing ? "Pause" : "Play"}
                  onClick={() =>
                    playing ? setPlaying(false) : startPlayback()
                  }
                >
                  {playing ? <Pause size={18} /> : <Play size={18} />}
                </Button>
                <Button
                  icon={Download}
                  variant="outline"
                  disabled={
                    offline || pending.length > 0 || downloaded.size === 43
                  }
                  onClick={() => startDownload(chapters.map((v) => v.number))}
                >
                  Download book
                </Button>
                <Button
                  variant="ghost"
                  icon={List}
                  onClick={() => go("downloads")}
                >
                  Manage downloads
                </Button>
              </div>
              <div>
                <h3 className="mb-3 text-sm font-semibold">Chapters</h3>
                <div className="overflow-hidden rounded-xl border border-border-default">
                  {chapterList}
                </div>
              </div>
            </div>
          )}
          {screen === "downloads" && (
            <div className="mx-auto max-w-3xl space-y-5 p-6 sm:p-8">
              <div className="flex items-center gap-4">
                <Cover />
                <div>
                  <h2 className="text-xl font-semibold">{title}</h2>
                  <p className="mt-1 text-sm text-text-secondary">
                    {downloaded.size} of 43 chapters on this device
                    {failedDownloads.size > 0
                      ? ` · ${failedDownloads.size} need retry`
                      : ""}
                  </p>
                </div>
              </div>
              <p className="text-sm text-text-secondary">
                Available transcripts are included. Downloading does not
                generate new transcripts.
              </p>
              {pending.length > 0 && (
                <div
                  role="status"
                  className="space-y-3 rounded-xl border border-border-default bg-surface-subtle p-4"
                >
                  <p className="text-sm">
                    Preparing chapter {pending[0]} · {pending.length} remaining
                  </p>
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label="Cancel unfinished downloads"
                    title="Cancel unfinished downloads"
                    onClick={() => setPending([])}
                  >
                    <X size={18} />
                  </Button>
                  <p className="text-xs text-text-secondary">
                    Completed chapters are kept.
                  </p>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  icon={Download}
                  disabled={
                    offline || pending.length > 0 || downloaded.size === 43
                  }
                  onClick={() => startDownload(chapters.map((v) => v.number))}
                >
                  Download remaining chapters
                </Button>
                <div
                  className="relative flex items-center"
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget))
                      setConfirmation(undefined);
                  }}
                >
                  <Button
                    variant={confirmation === "remove" ? "danger" : "ghost"}
                    size="icon"
                    aria-label={
                      confirmation === "remove"
                        ? "Confirm remove downloads"
                        : "Remove downloads"
                    }
                    aria-describedby={
                      confirmation === "remove"
                        ? "remove-downloads-scope"
                        : undefined
                    }
                    title={
                      confirmation === "remove"
                        ? "Click again to remove downloads"
                        : "Remove downloads"
                    }
                    disabled={downloaded.size === 0}
                    onClick={() => {
                      if (confirmation !== "remove") setConfirmation("remove");
                      else {
                        setDownloaded(new Set());
                        setPending([]);
                        setPlaying(false);
                        setConfirmation(undefined);
                      }
                    }}
                  >
                    {confirmation === "remove" ? (
                      <Check size={18} />
                    ) : (
                      <Trash2 size={18} />
                    )}
                  </Button>
                  {confirmation === "remove" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="absolute start-full top-0 ms-2"
                      aria-label="Cancel remove downloads"
                      title="Cancel"
                      onClick={() => setConfirmation(undefined)}
                    >
                      <X size={16} />
                    </Button>
                  )}
                  {confirmation === "remove" && (
                    <p
                      id="remove-downloads-scope"
                      role="status"
                      className="pointer-events-none absolute end-0 top-full z-20 mt-2 w-72 rounded-lg border border-border-default bg-surface-card p-3 text-xs leading-5 text-text-secondary shadow-float"
                    >
                      Remove {downloaded.size} downloaded chapters and their
                      offline transcripts for “{title}” from this device?
                      Playback stops. Subscription, progress, and Study Basket
                      stay.
                    </p>
                  )}
                </div>
              </div>
              <div className="overflow-hidden rounded-xl border border-border-default">
                {chapterList}
              </div>
              <p className="text-xs text-text-muted">
                Browser storage may be cleared by your browser. Desktop uses app
                storage.
              </p>
            </div>
          )}
        </main>
      )}
      {screen !== "intensive" && hasPlayer && (
        <footer
          aria-label="Audiobook player"
          className="shrink-0 border-t border-border-default bg-surface-card/95 shadow-float backdrop-blur-xl"
          onKeyDown={(event) => {
            if (
              event.target instanceof HTMLInputElement ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey
            )
              return;
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              setPosition((value) =>
                Math.max(
                  0,
                  Math.min(655, value + (event.key === "ArrowLeft" ? -5 : 5)),
                ),
              );
            }
          }}
        >
          <div className="group relative h-1 bg-surface-raised hover:h-2">
            <div
              className="h-full bg-action-primary-bg"
              style={{ width: `${(position / 655) * 100}%` }}
            />
            <input
              aria-label="Chapter position"
              type="range"
              min={0}
              max={655}
              value={position}
              aria-valuetext={`${time(position)} of ${time(655)}`}
              onChange={(event) => setPosition(Number(event.target.value))}
              className="absolute inset-x-0 -top-1 h-3 w-full cursor-pointer opacity-0 focus-visible:opacity-100"
            />
          </div>
          <DesktopAudioPlayerBarLayout
            leading={
              <button
                type="button"
                aria-label="Open audiobook details"
                title={title}
                className="flex min-w-0 items-center gap-3 text-start"
                onClick={() => go("book")}
              >
                <Cover className="h-12 w-12 md:h-14 md:w-14" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">
                    {chapter}. {current.title}
                  </span>
                  <span className="block truncate text-xs text-text-muted">
                    {title}
                  </span>
                </span>
              </button>
            }
            playback={
              <DesktopAudioPlaybackControls
                isPlaying={playing}
                disabled={!playable}
                toggleLabel={playing ? "Pause" : "Play"}
                backLabel="Skip back 5 seconds"
                forwardLabel="Skip forward 5 seconds"
                onBack={() => setPosition(Math.max(0, position - 5))}
                onForward={() => setPosition(Math.min(655, position + 5))}
                onToggle={() => {
                  setSpeedExpanded(false);
                  setPlaying(!playing);
                }}
              />
            }
            trailing={
              <>
                <button
                  type="button"
                  aria-label="Chapters"
                  title="Chapters"
                  aria-haspopup="dialog"
                  className="shrink-0 rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
                  onClick={() => {
                    setSpeedExpanded(false);
                    setSheet("chapters");
                  }}
                >
                  <ListMusic className="h-5 w-5" />
                </button>
                <DesktopAudioSpeedControl
                  expanded={speedExpanded}
                  rateLabel={`${speed.toFixed(1)}x`}
                  expandLabel={`Playback speed: ${speed.toFixed(1)}x`}
                  collapseLabel="Collapse speed control"
                  decreaseLabel="Decrease playback speed"
                  increaseLabel="Increase playback speed"
                  canDecrease={speed > 0.5}
                  canIncrease={speed < 2}
                  onExpand={() => setSpeedExpanded(true)}
                  onCollapse={() => setSpeedExpanded(false)}
                  onDecrease={() =>
                    setSpeed((value) =>
                      Math.max(0.5, Math.round((value - 0.1) * 10) / 10),
                    )
                  }
                  onIncrease={() =>
                    setSpeed((value) =>
                      Math.min(2, Math.round((value + 0.1) * 10) / 10),
                    )
                  }
                />
                <div className="hidden w-28 shrink-0 text-right font-mono text-xs text-text-muted sm:block">
                  <span className="text-action-primary-bg">
                    {time(position)}
                  </span>
                  <span className="mx-1">/</span>
                  <span>{time(655)}</span>
                </div>
                <button
                  type="button"
                  aria-label="Close player"
                  title="Close player"
                  className="shrink-0 rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-status-error-fg"
                  onClick={() => {
                    setPlaying(false);
                    setHasPlayer(false);
                  }}
                >
                  <X className="h-5 w-5" />
                </button>
              </>
            }
          />
        </footer>
      )}
      <Dialog
        isOpen={Boolean(sheet)}
        onClose={() => setSheet(undefined)}
        title="Chapters · 43"
        maxWidth="max-w-3xl"
      >
        <p className="mb-3 text-sm font-medium">{title}</p>
        {offline && (
          <p className="mb-3 text-xs text-text-secondary">
            Offline · Downloaded chapters and saved transcripts are available.
          </p>
        )}
        {chapterList}
      </Dialog>
    </div>
  );
}
