// Review-only controller. No routes, services, audio engine, or persistence.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
import {
  BookOpen,
  Check,
  CheckCheck,
  Download,
  Eye,
  FileText,
  FileWarning,
  Headphones,
  ListMusic,
  Pause,
  Play,
  RotateCw,
  Rss,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileTopHeader, NativeBottomSheet } from "../../components/ui";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { PlaybackSeekBar } from "../../features/player/PlaybackSeekBar";
import { PodcastPlaybackSpeedControl } from "../../features/podcast/PodcastPlaybackSpeedControl";
import { PodcastPlayButtonSurface } from "../../features/podcast/PodcastPlayButtonSurface";
import {
  PodcastListenHeader,
  PodcastListenBody,
  PodcastArtworkTitleStage,
  PodcastSkipButton,
} from "../../features/podcast/PodcastListenLayout";
import { AudioCurrentListRow } from "../../features/podcast/AudioCurrentListRow";
import { usePodcastPlayerAdjustment } from "../../features/podcast/usePodcastPlayerAdjustment";
import { getPodcastSkipStepsForPlaybackRate } from "@lumoralingo/shared";
import {
  createThemedStyles,
  useMobileTheme,
  useThemedStyles,
} from "../../theme";
import { AudiobookIntensivePreview } from "./AudiobookIntensivePreview";

type Screen = "library" | "subscribe" | "book" | "listen" | "intensive";
type Transcript = "ready" | "missing" | "generating" | "failed" | "mismatch";
type Confirmation = "remove" | "unsubscribe";
export interface AudiobookPreviewProps {
  initialScreen?: Screen;
  initialTranscript?: Transcript;
  offline?: boolean;
  initialSheet?: "chapters";
  initialSpeedExpanded?: boolean;
  initialConfirmation?: Confirmation;
  initialDownloadFailure?: boolean;
}
const title = "Adventures of Huckleberry Finn";
const coverSource = require("./assets/huckleberry-finn.jpg");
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
const chapters = Array.from({ length: 43 }, (_, index) => ({
  number: index + 1,
  title: names[index] ?? `Chapter ${String(index + 1).padStart(2, "0")}`,
}));
const time = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function Action({
  label,
  icon: Icon,
  onPress,
  showLabel = false,
  primary = false,
  danger = false,
  disabled = false,
  selected = false,
  busy = false,
  width,
  hint,
  testID,
  quiet = false,
}: {
  label: string;
  icon: LucideIcon;
  onPress: () => void;
  showLabel?: boolean;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  selected?: boolean;
  busy?: boolean;
  width?: number;
  hint?: string;
  testID?: string;
  quiet?: boolean;
}) {
  const s = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const color = primary
    ? colors.action.primaryFg
    : danger
      ? colors.status.errorFg
      : colors.text.primary;
  return (
    <StyledPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled, selected, busy }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.action,
        !showLabel && s.iconAction,
        quiet && s.quietAction,
        primary && s.primary,
        danger && s.danger,
        width !== undefined && { width },
        disabled && s.disabled,
        pressed && !disabled && s.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={color} />
      ) : (
        <Icon size={18} color={color} />
      )}
      {showLabel && (
        <Text numberOfLines={1} style={[s.actionText, { color }]}>
          {label}
        </Text>
      )}
    </StyledPressable>
  );
}
function Cover({ size = 64 }: { size?: number }) {
  const s = useThemedStyles(styles);
  return (
    <Image
      source={coverSource}
      accessibilityLabel={`${title} cover`}
      accessible
      contentFit="contain"
      style={[s.cover, { width: size, height: size }]}
    />
  );
}
function InlineConfirmation({
  kind,
  armed,
  disabled,
  onPress,
  onCancel,
  description,
  onMeasure,
}: {
  kind: Confirmation;
  armed: boolean;
  disabled?: boolean;
  onPress: () => void;
  onCancel: () => void;
  description: string;
  onMeasure: (x: number, y: number, width: number, height: number) => void;
}) {
  const anchor = useRef<View>(null);
  useEffect(() => {
    if (!armed) return;
    const frame = requestAnimationFrame(() =>
      anchor.current?.measureInWindow(onMeasure),
    );
    return () => cancelAnimationFrame(frame);
  }, [armed, onMeasure]);
  const s = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const subscription = kind === "unsubscribe";
  const label = subscription
    ? armed
      ? "Confirm unsubscribe"
      : "Unsubscribe from audiobook"
    : armed
      ? "Confirm remove downloads"
      : "Remove downloads";
  return (
    <View
      ref={anchor}
      collapsable={false}
      testID={`${kind}-confirmation`}
      style={[s.confirmGroup, { width: subscription ? 132 : 44 }]}
      onAccessibilityEscape={onCancel}
    >
      <StyledPressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={
          armed ? description : "Tap once to review, then again to confirm"
        }
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          s.action,
          subscription ? s.subscriptionButton : s.iconAction,
          armed && s.danger,
          disabled && s.disabled,
          pressed && s.pressed,
        ]}
      >
        {armed ? (
          <CheckCheck size={18} color={colors.status.errorFg} />
        ) : subscription ? (
          <Check size={18} color={colors.text.primary} />
        ) : (
          <Trash2 size={18} color={colors.text.primary} />
        )}
        {subscription && (
          <Text numberOfLines={1} style={[s.actionText, armed && s.dangerText]}>
            {armed ? "Confirm" : "Subscribed"}
          </Text>
        )}
      </StyledPressable>
    </View>
  );
}

export function AudiobookExperiencePreview({
  initialScreen = "listen",
  initialTranscript = "ready",
  offline = false,
  initialSheet,
  initialSpeedExpanded = false,
  initialConfirmation,
  initialDownloadFailure = false,
}: AudiobookPreviewProps) {
  const s = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [sheet, setSheet] = useState(initialSheet);
  const [confirmation, setConfirmation] = useState(initialConfirmation);
  const root = useRef<View>(null);
  const sheetRoot = useRef<View>(null);
  const [hintPosition, setHintPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const measureHint = useCallback(
    (x: number, y: number, width: number, height: number) => {
      const host = sheet === "chapters" ? sheetRoot : root;
      host.current?.measureInWindow((rootX, rootY, rootWidth, rootHeight) => {
        setHintPosition({
          left: Math.max(
            12,
            Math.min(x + width - rootX - 264, rootWidth - 276),
          ),
          top: Math.max(0, Math.min(y + height - rootY + 8, rootHeight - 200)),
        });
      });
    },
    [sheet],
  );
  useEffect(() => {
    setHintPosition(null);
  }, [confirmation, sheet]);
  const [chapter, setChapter] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [hasPlayer, setHasPlayer] = useState(initialScreen !== "subscribe");
  const [returnScreen, setReturnScreen] = useState<Screen>("listen");
  const [playerReturnScreen, setPlayerReturnScreen] =
    useState<Screen>("library");
  const [position, setPosition] = useState(
    initialScreen === "subscribe" ? 0 : 272,
  );
  const [speed, setSpeed] = useState(1);
  const [transcripts, setTranscripts] = useState<Record<number, Transcript>>({
    1: initialTranscript === "mismatch" ? "missing" : initialTranscript,
    2: "ready",
    3: "ready",
  });
  const [transcriptJob, setTranscriptJob] = useState<number | null>(
    initialTranscript === "generating" ? 1 : null,
  );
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
  const {
    activeAdjustment,
    expandAdjustmentControl,
    collapseAdjustmentControl,
    resetAdjustmentAutoFold,
  } = usePodcastPlayerAdjustment();
  useEffect(() => {
    if (initialSpeedExpanded) expandAdjustmentControl("speed");
  }, [initialSpeedExpanded, expandAdjustmentControl]);
  useEffect(() => {
    if (!confirmation) return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      setConfirmation(undefined);
      return true;
    });
    return () => handler.remove();
  }, [confirmation]);
  const playable = !offline || downloaded.has(chapter);
  const go = (next: Screen) => {
    setScreen(next);
    setSheet(undefined);
    setConfirmation(undefined);
    setNotice("");
    collapseAdjustmentControl();
  };
  const startPlayback = () => {
    setHasPlayer(true);
    setPlaying(true);
  };
  const openListening = () => {
    if (screen !== "listen") setPlayerReturnScreen(screen);
    setHasPlayer(true);
    go("listen");
  };
  const openChapters = () => {
    setConfirmation(undefined);
    collapseAdjustmentControl();
    setSheet("chapters");
  };
  const handleTranscriptAction = (number: number) => {
    if (transcripts[number] === "ready") {
      if (offline && !downloaded.has(number)) return;
      if (screen !== "intensive") setReturnScreen(screen);
      if (number !== chapter) setPosition(0);
      setChapter(number);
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
      setNotice(
        "This chapter isn’t downloaded. Choose a downloaded chapter, or reconnect to get it.",
      );
      setSheet(undefined);
      return;
    }
    if (screen === "intensive") {
      if (transcripts[number] === "ready") handleTranscriptAction(number);
      return;
    }
    if (number !== chapter) setPosition(0);
    setChapter(number);
    startPlayback();
    setSheet(undefined);
    setConfirmation(undefined);
    setNotice("");
  };
  const startDownload = (numbers: number[]) => {
    setPending((items) => [
      ...new Set([...items, ...numbers.filter((n) => !downloaded.has(n))]),
    ]);
    setFailedDownloads(
      (items) => new Set([...items].filter((n) => !numbers.includes(n))),
    );
  };
  const transcriptAction = (number: number, compact = false) => {
    const state = transcripts[number] ?? "missing";
    const label =
      state === "ready"
        ? "Intensive Listening"
        : state === "generating"
          ? "Transcribing…"
          : state === "failed"
            ? "Retry transcript"
            : "Generate transcript";
    return (
      <Action
        label={label}
        hint={`Chapter ${number}`}
        testID={`transcript-action-${number}`}
        icon={
          state === "ready"
            ? Headphones
            : state === "failed"
              ? FileWarning
              : FileText
        }
        showLabel={!compact}
        quiet={compact}
        busy={state === "generating"}
        disabled={
          state === "generating" ||
          (state !== "ready" && transcriptJob !== null) ||
          (offline && (state !== "ready" || !downloaded.has(number)))
        }
        onPress={() => handleTranscriptAction(number)}
      />
    );
  };
  const renderChapter = ({ item }: { item: (typeof chapters)[number] }) => (
    <View style={s.chapterCard}>
      <AudioCurrentListRow
        testID={`chapter-row-${item.number}`}
        title={item.title}
        subtitle={
          pending.includes(item.number)
            ? "Waiting to download"
            : failedDownloads.has(item.number)
              ? "Download failed"
              : transcripts[item.number] === "generating"
                ? "Transcribing…"
                : transcripts[item.number] === "failed"
                  ? "Transcript failed"
                  : transcripts[item.number] === "ready"
                    ? "Transcript ready"
                    : downloaded.has(item.number)
                      ? "Downloaded"
                      : "Not downloaded"
        }
        leading={
          <Text style={s.number}>{String(item.number).padStart(2, "0")}</Text>
        }
        selected={item.number === chapter}
        disabled={
          screen === "intensive" && transcripts[item.number] !== "ready"
        }
        label={`${screen === "intensive" ? "Study" : "Play"} chapter ${item.number}: ${item.title}`}
        onSelect={() => openChapter(item.number)}
        actions={
          <>
            <View
              style={s.downloadSlot}
              testID={`download-slot-${item.number}`}
            >
              {downloaded.has(item.number) ? (
                <View
                  accessible
                  accessibilityLabel={`Chapter ${item.number} downloaded`}
                  style={s.downloadSlot}
                >
                  <Check size={18} color={colors.status.successFg} />
                </View>
              ) : (
                <Action
                  label={
                    failedDownloads.has(item.number)
                      ? `Retry download for chapter ${item.number}`
                      : `Download chapter ${item.number}`
                  }
                  icon={failedDownloads.has(item.number) ? RotateCw : Download}
                  quiet
                  disabled={offline || pending.includes(item.number)}
                  onPress={() => startDownload([item.number])}
                />
              )}
            </View>
            {transcriptAction(item.number, true)}
          </>
        }
      />
    </View>
  );
  const stepSpeed = (direction: -1 | 1) => {
    setSpeed((value) =>
      Math.max(
        0.5,
        Math.min(2, Math.round((value + direction * 0.1) * 10) / 10),
      ),
    );
    resetAdjustmentAutoFold();
  };
  const skip = getPodcastSkipStepsForPlaybackRate(speed);
  const hasChapterPage = screen === "book";
  const removeAction = (inSheet = false) => (
    <InlineConfirmation
      kind="remove"
      onMeasure={measureHint}
      armed={confirmation === "remove" && inSheet === (sheet === "chapters")}
      disabled={downloaded.size === 0}
      description={`Remove ${downloaded.size} downloaded chapters and offline transcripts for “${title}” from this device? Playback stops. Subscription, progress, and Study Basket stay.`}
      onCancel={() => setConfirmation(undefined)}
      onPress={() => {
        if (confirmation !== "remove") setConfirmation("remove");
        else {
          setDownloaded(new Set());
          setPending([]);
          setPlaying(false);
          setConfirmation(undefined);
        }
      }}
    />
  );
  const downloadAction = (showLabel = false) => (
    <Action
      label={
        pending.length > 0 ? "Cancel unfinished downloads" : "Download book"
      }
      icon={pending.length > 0 ? X : Download}
      showLabel={showLabel}
      disabled={pending.length === 0 && (offline || downloaded.size === 43)}
      onPress={() =>
        pending.length > 0
          ? setPending([])
          : startDownload(chapters.map((item) => item.number))
      }
    />
  );
  const downloadActions = (
    <View style={s.downloadActions}>
      <Text style={s.caption}>
        {downloaded.size} of 43 chapters on this device
      </Text>
      <View style={s.row}>
        {downloadAction(true)}
        {removeAction(true)}
      </View>
    </View>
  );
  const confirmationHint = confirmation && (
    <View
      pointerEvents="box-none"
      testID={`${confirmation}-hint`}
      accessibilityElementsHidden={!hintPosition}
      importantForAccessibility={hintPosition ? "yes" : "no-hide-descendants"}
      style={[s.confirmHint, hintPosition ?? { left: 12, top: 0, opacity: 0 }]}
    >
      <Text accessibilityLiveRegion="polite" style={[s.caption, s.flex]}>
        {confirmation === "unsubscribe"
          ? `Unsubscribe from “${title}”? Feed updates stop. Downloads, progress, and learning history stay.`
          : `Remove ${downloaded.size} downloaded chapters and offline transcripts for “${title}” from this device? Playback stops. Subscription, progress, and Study Basket stay.`}
      </Text>
      <Action
        label={
          confirmation === "unsubscribe"
            ? "Cancel unsubscribe"
            : "Cancel remove downloads"
        }
        icon={X}
        onPress={() => setConfirmation(undefined)}
      />
    </View>
  );
  const pageHeader = (
    <View style={screen === "listen" ? s.flex : s.content}>
      {screen === "library" && (
        <>
          <View style={s.wrap}>
            <Action
              label="All books"
              icon={BookOpen}
              showLabel
              primary={!deviceOnly}
              selected={!deviceOnly}
              onPress={() => setDeviceOnly(false)}
            />
            <Action
              label="On this device"
              icon={Download}
              showLabel
              primary={deviceOnly}
              selected={deviceOnly}
              onPress={() => setDeviceOnly(true)}
            />
          </View>
          {(deviceOnly ? downloaded.size > 0 : subscribed) ? (
            <View style={s.card}>
              <StyledPressable
                accessibilityRole="button"
                accessibilityLabel={`Open ${title}`}
                onPress={() => go("book")}
                style={s.row}
              >
                <Cover size={80} />
                <View style={s.flex}>
                  <Text style={s.bookTitle}>{title}</Text>
                  <Text style={s.caption}>
                    Mark Twain · Loyal Books · RSS
                    {subscribed ? "" : " · Not subscribed"}
                  </Text>
                </View>
              </StyledPressable>
              <View style={s.row}>
                <Text style={[s.caption, s.flex]}>
                  Chapter {chapter} · {time(position)} · {downloaded.size}{" "}
                  chapters downloaded
                </Text>
                <Action
                  label={playing ? "Pause audiobook" : "Continue listening"}
                  icon={playing ? Pause : Play}
                  primary
                  disabled={!playable}
                  onPress={() => {
                    if (playing) setPlaying(false);
                    else {
                      startPlayback();
                      openListening();
                    }
                  }}
                />
              </View>
            </View>
          ) : (
            <Text style={s.body}>
              {deviceOnly
                ? "No chapters downloaded on this device."
                : "Subscribe to an audiobook to add it to your library."}
            </Text>
          )}
          <Action
            label="Subscribe via RSS"
            icon={Rss}
            showLabel
            disabled={offline}
            onPress={() => go("subscribe")}
          />
          {offline && (
            <Text style={s.body}>
              Your downloaded chapters are ready to play. No sign-in needed.
            </Text>
          )}
        </>
      )}
      {screen === "subscribe" && (
        <>
          <Text style={s.heading}>Add an audiobook feed</Text>
          <Text style={s.body}>
            Paste a public RSS feed to preview the book and chapter order.
          </Text>
          <Text style={s.label}>Audiobook RSS URL</Text>
          <TextInput
            accessibilityLabel="Audiobook RSS URL"
            style={s.input}
            value={url}
            onChangeText={(value) => {
              setUrl(value);
              setPreview(false);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://…"
            placeholderTextColor={colors.text.muted}
          />
          <Action
            label="Preview audiobook"
            icon={Eye}
            showLabel
            primary
            disabled={!url || offline}
            onPress={() => setPreview(true)}
          />
          {preview && (
            <View style={s.card}>
              <View style={s.row}>
                <Cover />
                <View style={s.flex}>
                  <Text style={s.bookTitle}>{title}</Text>
                  <Text style={s.caption}>Mark Twain · Loyal Books</Text>
                </View>
              </View>
              <Text style={s.label}>English · 43 chapters</Text>
              <Text style={s.body}>
                Publisher’s chapter order · total duration not confirmed
              </Text>
              {chapters.slice(0, 3).map((item) => (
                <Text key={item.number} style={s.body}>
                  {item.number}. {item.title}
                </Text>
              ))}
              <Text style={s.body}>
                Subscribing adds this book to your library. No audio is
                downloaded and no transcript is generated.
              </Text>
              <Action
                label={subscribed ? "Open audiobook" : "Subscribe"}
                icon={subscribed ? BookOpen : Rss}
                showLabel
                primary
                onPress={() => {
                  setSubscribed(true);
                  go("book");
                }}
              />
              <Text style={s.caption}>
                Review fixture: any URL previews this sample book.
              </Text>
            </View>
          )}
        </>
      )}
      {screen === "book" && (
        <>
          <View style={[s.row, s.bookHero]}>
            <Cover size={88} />
            <View style={s.flex}>
              <Text style={s.bookTitle}>{title}</Text>
              <Text style={s.caption}>Mark Twain · English · 43 chapters</Text>
            </View>
          </View>
          <Text style={s.caption}>Loyal Books · RSS</Text>
          <View style={s.bookActions} testID="audiobook-book-actions">
            {subscribed ? (
              <InlineConfirmation
                kind="unsubscribe"
                onMeasure={measureHint}
                armed={confirmation === "unsubscribe"}
                disabled={offline}
                description={`Unsubscribe from “${title}”? Feed updates stop. Downloads, progress, and learning history stay.`}
                onCancel={() => setConfirmation(undefined)}
                onPress={() => {
                  if (confirmation !== "unsubscribe")
                    setConfirmation("unsubscribe");
                  else {
                    setSubscribed(false);
                    setDeviceOnly(true);
                    go("library");
                  }
                }}
              />
            ) : (
              <Action
                label="Subscribe"
                icon={Rss}
                showLabel
                width={132}
                disabled={offline}
                onPress={() => setSubscribed(true)}
              />
            )}
            <Action
              label={playing ? "Pause audiobook" : "Continue listening"}
              icon={playing ? Pause : Play}
              primary
              disabled={!playable}
              onPress={() => {
                if (playing) setPlaying(false);
                else {
                  startPlayback();
                  openListening();
                }
              }}
            />
            {downloadAction()}
            {removeAction()}
          </View>
          <View>
            <Text style={s.label}>Chapters</Text>
            <Text style={s.caption}>
              {downloaded.size} of 43 chapters on this device
            </Text>
          </View>
        </>
      )}
      {screen === "listen" && (
        <PodcastListenBody
          stage={
            <PodcastArtworkTitleStage
              title={`${chapter}. ${chapters[chapter - 1].title}`}
              subtitle={title}
              titleLabel="Open audiobook details"
              onTitlePress={() => go("book")}
              artwork={
                <Image
                  source={coverSource}
                  accessible
                  accessibilityLabel={`${title} cover`}
                  contentFit="contain"
                  style={{ width: "100%", height: "100%" }}
                />
              }
            />
          }
          actions={
            <>
              <PodcastPlaybackSpeedControl
                expanded={activeAdjustment === "speed"}
                rateLabel={`${speed.toFixed(1)}x`}
                canDecrease={speed > 0.5}
                canIncrease={speed < 2}
                onExpand={() => expandAdjustmentControl("speed")}
                onCollapse={collapseAdjustmentControl}
                onDecrease={() => stepSpeed(-1)}
                onIncrease={() => stepSpeed(1)}
              />
              <Action
                label="Chapters"
                icon={ListMusic}
                onPress={openChapters}
              />
              <Action
                label={
                  downloaded.has(chapter)
                    ? "Manage downloaded chapters"
                    : `Download chapter ${chapter}`
                }
                icon={downloaded.has(chapter) ? Check : Download}
                disabled={
                  pending.includes(chapter) ||
                  (offline && !downloaded.has(chapter))
                }
                onPress={() =>
                  downloaded.has(chapter)
                    ? openChapters()
                    : startDownload([chapter])
                }
              />
              {transcriptAction(chapter)}
            </>
          }
          progress={
            <View className="w-full mb-8">
              <PlaybackSeekBar
                accessibilityLabel="Chapter position"
                durationMillis={655000}
                positionMillis={position * 1000}
                onSeek={(millis) => setPosition(Math.floor(millis / 1000))}
                testIDPrefix="audiobook-preview"
              />
              <View style={s.between}>
                <Text className="text-text-muted text-xs font-mono">
                  {time(position)}
                </Text>
                <Text className="text-text-muted text-xs font-mono">
                  {time(655 - position)}
                </Text>
              </View>
            </View>
          }
          transport={
            <>
              <PodcastSkipButton
                direction="back"
                label={`Skip back ${skip.backwardSeconds} seconds`}
                onPress={() =>
                  setPosition(Math.max(0, position - skip.backwardSeconds))
                }
              />
              <PodcastPlayButtonSurface
                isPlaying={playing}
                disabled={!playable}
                label={playing ? "Pause" : "Play"}
                onPress={() => {
                  collapseAdjustmentControl();
                  setPlaying(!playing);
                }}
              />
              <PodcastSkipButton
                direction="forward"
                label={`Skip forward ${skip.forwardSeconds} seconds`}
                onPress={() =>
                  setPosition(Math.min(655, position + skip.forwardSeconds))
                }
              />
            </>
          }
        />
      )}
    </View>
  );
  return (
    <View ref={root} collapsable={false} style={s.root}>
      {screen === "intensive" ? (
        <AudiobookIntensivePreview
          key={chapter}
          chapter={chapter}
          chapterTitle={chapters[chapter - 1].title}
          onBack={() => go(returnScreen)}
          onOpenChapters={openChapters}
        />
      ) : (
        <>
          {screen === "listen" ? (
            <PodcastListenHeader
              collapseLabel="Minimize player"
              onCollapse={() => go(playerReturnScreen)}
              status={
                <Text className="text-text-muted text-xs font-bold tracking-widest">
                  {playing ? "Playing" : "Now playing"}
                </Text>
              }
            />
          ) : (
            <MobileTopHeader
              title={
                screen === "library"
                  ? "Audiobooks"
                  : screen === "subscribe"
                    ? "Subscribe via RSS"
                    : screen === "book"
                      ? "Audiobook details"
                      : "Audiobooks"
              }
              onBack={() => go("library")}
            />
          )}
          {offline && <Text style={s.offline}>Offline</Text>}
          {!!notice && (
            <View style={s.notice}>
              <Text accessibilityLiveRegion="polite" style={[s.body, s.flex]}>
                {notice}
              </Text>
              <Action
                label="Dismiss notice"
                icon={X}
                onPress={() => setNotice("")}
              />
            </View>
          )}
          {hasChapterPage ? (
            <FlatList
              key={screen}
              data={chapters}
              renderItem={renderChapter}
              keyExtractor={(item) => String(item.number)}
              ListHeaderComponent={pageHeader}
              contentContainerStyle={s.listContent}
              onScrollBeginDrag={() => setConfirmation(undefined)}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={6}
              maxToRenderPerBatch={6}
              windowSize={5}
            />
          ) : screen === "listen" ? (
            pageHeader
          ) : (
            <ScrollView
              key={screen}
              style={s.flex}
              contentContainerStyle={s.scrollContent}
              keyboardShouldPersistTaps="handled"
              onScrollBeginDrag={() => setConfirmation(undefined)}
            >
              {pageHeader}
            </ScrollView>
          )}
          {["library", "book"].includes(screen) && hasPlayer && (
            <View
              style={[s.mini, { paddingBottom: Math.max(12, insets.bottom) }]}
            >
              <StyledPressable
                accessibilityRole="button"
                accessibilityLabel="Expand player"
                onPress={openListening}
                style={[s.row, s.flex]}
              >
                <Cover size={44} />
                <View style={s.flex}>
                  <Text numberOfLines={1} style={s.label}>
                    {chapters[chapter - 1].title}
                  </Text>
                  <Text numberOfLines={1} style={s.caption}>
                    {title} · Chapter {chapter}
                  </Text>
                </View>
              </StyledPressable>
              <Action
                label="Chapters"
                icon={ListMusic}
                onPress={openChapters}
              />
              <Action
                label={playing ? "Pause" : "Play"}
                icon={playing ? Pause : Play}
                disabled={!playable}
                onPress={() => setPlaying(!playing)}
              />
            </View>
          )}
        </>
      )}
      {!sheet && confirmationHint}
      {sheet === "chapters" && (
        <NativeBottomSheet
          visible
          onDismiss={() => {
            setSheet(undefined);
            setConfirmation(undefined);
          }}
          snapPoints={["55%", "100%"]}
          testID="audiobook-chapters-sheet"
        >
          <View ref={sheetRoot} collapsable={false} style={s.flex}>
            <View style={s.sheetHeader}>
              <View style={s.flex}>
                <Text style={s.bookTitle}>Chapters · 43</Text>
                <Text numberOfLines={1} style={s.caption}>
                  {title}
                </Text>
              </View>
              <Action
                label="Close chapters"
                icon={X}
                onPress={() => {
                  setSheet(undefined);
                  setConfirmation(undefined);
                }}
              />
            </View>
            <View style={s.sheetDownloads}>{downloadActions}</View>
            <FlatList
              data={chapters}
              renderItem={renderChapter}
              keyExtractor={(item) => String(item.number)}
              contentContainerStyle={{
                paddingBottom: Math.max(24, insets.bottom),
              }}
              initialNumToRender={6}
              maxToRenderPerBatch={6}
              windowSize={5}
              keyboardShouldPersistTaps="handled"
              onScrollBeginDrag={() => setConfirmation(undefined)}
            />
            {confirmationHint}
          </View>
        </NativeBottomSheet>
      )}
    </View>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, backgroundColor: colors.surface.canvas },
  flex: { flex: 1, minWidth: 0 },
  scrollContent: { flexGrow: 1, paddingBottom: 24 },
  listContent: { paddingBottom: 24 },
  content: { padding: 16, gap: 16, zIndex: 2 },
  bookHero: { alignItems: "flex-start" },
  bookActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  wrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  between: { flexDirection: "row", justifyContent: "space-between" },

  heading: {
    fontSize: 23,
    lineHeight: 30,
    fontWeight: "600",
    color: colors.text.primary,
  },
  bookTitle: {
    fontSize: 18,
    lineHeight: 26,
    fontWeight: "600",
    color: colors.text.primary,
  },
  label: {
    fontSize: 14,
    lineHeight: 22,
    fontWeight: "600",
    color: colors.text.primary,
  },
  body: { fontSize: 14, lineHeight: 23, color: colors.text.secondary },
  caption: { fontSize: 11, lineHeight: 18, color: colors.text.secondary },
  card: {
    borderWidth: 1,
    borderColor: colors.border.default,
    borderRadius: 16,
    backgroundColor: colors.surface.card,
    padding: 16,
    gap: 12,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.border.default,
    borderRadius: 12,
    padding: 14,
    fontSize: 14,
    color: colors.text.primary,
    backgroundColor: colors.surface.subtle,
    minHeight: 52,
  },
  cover: {
    borderWidth: 1,
    borderColor: colors.border.default,
    borderRadius: 8,
    flexShrink: 0,
  },

  action: {
    height: 44,
    flexDirection: "row",
    gap: 6,
    borderWidth: 1,
    borderColor: colors.border.default,
    borderRadius: 22,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface.card,
  },
  iconAction: { width: 44, paddingHorizontal: 0 },
  quietAction: { borderWidth: 0, backgroundColor: "transparent" },
  actionText: {
    fontSize: 12,
    fontWeight: "500",
    textAlign: "center",
    flexShrink: 1,
  },
  primary: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  danger: { borderColor: colors.status.errorFg },
  dangerText: { color: colors.status.errorFg },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  confirmGroup: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    zIndex: 20,
  },
  subscriptionButton: { width: 132 },
  confirmHint: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    top: 52,
    width: 264,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    zIndex: 30,
    elevation: 4,
  },
  downloadActions: { gap: 8 },
  sheetDownloads: { paddingHorizontal: 16, paddingBottom: 12 },
  chapterCard: { marginHorizontal: 16, marginBottom: 8 },
  number: { color: colors.text.muted, fontSize: 11 },
  downloadSlot: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  mini: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    backgroundColor: colors.surface.subtle,
  },
  offline: {
    fontSize: 11,
    color: colors.text.secondary,
    paddingHorizontal: 12,
    paddingBottom: 4,
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
}));
