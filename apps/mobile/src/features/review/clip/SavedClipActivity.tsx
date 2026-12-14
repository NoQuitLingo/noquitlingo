import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { RotateCcw, RefreshCw } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { PodcastReviewClipResponse } from "@lumoralingo/api";
import {
  clipTranscriptPosition,
  getNextClipReviewSpeed,
} from "@lumoralingo/shared";
import { createFocusedSentenceActivityContribution } from "@lumoralingo/shared/current-activity";
import { useFocusedActivitySource } from "../../../currentActivity/useFocusedActivitySource";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { ABLoopIcon } from "../../../components/ui/ABLoopIcon";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { ActionRail } from "../../../components/ui/ActionRail";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { useClipFailureNotice } from "./useClipFailureNotice";
import { PodcastPlayButtonSurface } from "../../podcast/PodcastPlayButtonSurface";
import { ClipButton as Button } from "./ClipButton";
import { ClipWaveform } from "./ClipWaveform";
import { ClipTranscriptPreview } from "./ClipTranscriptPreview";
import { styles } from "./styles";
import {
  clipControlTarget,
  clipLineScrollOffset,
  clipPlaySize,
  fitClipWorkspace,
  waveformLead,
  workspaceInset,
} from "./clipWorkspaceLayout";
import { TaskBlock } from "./TaskMotion";
import { SavedClipReadingPane } from "./SavedClipReadingPane";
import {
  minClipLoopSeconds,
  useSavedClipAudio,
  type ClipMemory,
} from "./useSavedClipAudio";

const loopActionLabels = {
  off: "player:loop.setA",
  setB: "player:loop.setB",
  active: "podcast:review.mobile.closeLoop",
} as const;

export function clipClock(seconds: number, precise = false) {
  const time = Math.max(0, seconds || 0);
  const hundredths = Math.round(time * 100);
  const n = precise ? Math.floor(hundredths / 100) : Math.floor(time);
  const clock = `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
  return precise
    ? `${clock}.${String(hundredths % 100).padStart(2, "0")}`
    : clock;
}

type Props = {
  clip: PodcastReviewClipResponse;
  memory: ClipMemory;
  onAssistance: (
    kind: "replay" | "context" | "transcript" | "slow_playback",
  ) => void;
  onReloadTranscript: () => Promise<void>;
  refreshing: boolean;
  decision: (pause: () => void) => ReactNode;
};
export function SavedClipActivity({
  clip,
  memory,
  onAssistance,
  onReloadTranscript,
  refreshing,
  decision,
}: Props) {
  const st = useThemedStyles(styles),
    { t, formatter } = useI18n(),
    { colors } = useMobileTheme();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const audio = useSavedClipAudio(clip, memory, () => onAssistance("replay")),
    f = audio.frame;
  useClipFailureNotice(
    f.error ? t("podcast:review.mobile.audioUnavailable") : null,
  );
  const [read, setRead] = useState(memory.reader),
    [rate, setRate] = useState(memory.rate);
  const hasWords = Boolean(clip.transcript?.trim()),
    hasContext = Boolean(
      clip.previous_context?.trim() || clip.next_context?.trim(),
    );
  const readerOpen = read && hasWords;
  const activity = createFocusedSentenceActivityContribution({
    id: "mobile:podcast-clip-review",
    platform: "mobile",
    kind: "review",
    resource: {
      type: "review_set",
      id: `podcast-clip:${clip.id}`,
      title: clip.title,
      sourceId: `podcast:${clip.episode_id}`,
      sourceTitle: clip.source_title ?? undefined,
    },
    sentences: readerOpen ? [clip.transcript] : [],
    contextVisible: readerOpen,
  });
  useFocusedActivitySource(
    "mobile:podcast-clip-review",
    activity
      ? {
          contribution: activity,
          role: "primary",
          attention: "focused",
          signature: `${clip.id}:${readerOpen ? clip.transcript : "hidden"}`,
        }
      : null,
  );
  const transcriptFlight = useRef(false);
  const [retryingTranscript, setRetryingTranscript] = useState(false);
  const transcriptBusy = !hasWords && (refreshing || retryingTranscript);
  useEffect(() => {
    if (readerOpen) {
      onAssistance("transcript");
      if (hasContext) onAssistance("context");
    }
  }, [readerOpen, hasContext, onAssistance]);
  const [viewport, setViewport] = useState({ height: 0, width: 0 }),
    [clock, setClock] = useState(0),
    [textHeight, setTextHeight] = useState(0);
  const page = useRef<ScrollView>(null),
    reveal = useRef(read),
    pageOffset = useRef(0),
    manuallyScrolled = useRef(false);
  const { active, next } = clipTranscriptPosition(
    clip.timed_spans,
    readerOpen && f.ready ? f.position : NaN,
  );
  const onInlinePassage = useCallback(
    (y: number, height?: number) => {
      if (manuallyScrolled.current) return;
      const position = workspaceInset + y;
      if (height === undefined && !reveal.current) return;
      reveal.current = false;
      const next =
        height === undefined
          ? Math.max(0, position - 8)
          : clipLineScrollOffset(
              position,
              height,
              pageOffset.current,
              viewport.height,
            );
      if (Math.abs(next - pageOffset.current) < 1) return;
      page.current?.scrollTo({ y: next, animated: false });
    },
    [viewport.height],
  );
  const { waveHeight, readerMaxHeight } = fitClipWorkspace(
    viewport.height || 360,
    (clock || clipControlTarget) + (hasWords ? waveformLead : 0),
    hasWords ? textHeight || 84 * fontScale : null,
    fontScale,
  );
  const seconds = (value: number) =>
    formatter.formatNumber(value, {
      style: "unit",
      unit: "second",
      unitDisplay: "narrow",
      maximumFractionDigits: 2,
    });
  const cycleSpeed = () => {
    if (!f.ready) return;
    // Read the last applied rate so rapid taps don't repeat a stale render's step.
    const { rate: next, enteredSlowPlayback } = getNextClipReviewSpeed(
      memory.rate,
    );
    audio.setRate(next);
    setRate(next);
    if (enteredSlowPlayback) onAssistance("slow_playback");
  };
  const revealTranscript = useCallback(async () => {
    if (!hasWords && (transcriptFlight.current || refreshing)) return;
    reveal.current = true;
    manuallyScrolled.current = false;
    memory.reader = true;
    setRead(true);
    if (hasWords) return;
    // Keep the listening layout until there is an actual passage to reveal.
    transcriptFlight.current = true;
    setRetryingTranscript(true);
    try {
      await onReloadTranscript();
    } finally {
      transcriptFlight.current = false;
      setRetryingTranscript(false);
    }
  }, [hasWords, memory, onReloadTranscript, refreshing]);
  const nudge = (sign: -1 | 1) => (
    <Button
      id={sign < 0 ? "clip-nudge-back" : "clip-nudge-forward"}
      kind="step"
      direction={sign < 0 ? "back" : "forward"}
      label={t(
        sign < 0 ? "podcast:player.skipBack" : "podcast:player.skipForward",
        {
          time: seconds(
            sign < 0 ? audio.backwardSeconds : audio.forwardSeconds,
          ),
        },
      )}
      disabled={
        !f.ready ||
        (sign < 0 ? f.position <= 0 : f.position >= clip.duration_seconds)
      }
      action={() => void audio.nudge(sign)}
    />
  );
  const { loop } = audio;
  const awaitingB = loop.stage === "setB";
  const loopActive = loop.stage === "active";
  const loopLabel = t(loopActionLabels[loop.stage]);
  async function activateLoopOrSeek(waveTime?: number) {
    const blocked = await audio.activateLoopOrSeek(waveTime);
    if (!blocked) return;
    showNativeNotice({
      message: t(
        blocked === "tooLateForA"
          ? "podcast:review.mobile.loopMoveBack"
          : "podcast:review.mobile.loopMoveForward",
        { time: seconds(minClipLoopSeconds) },
      ),
      dedupeKey: blocked,
    });
  }
  const footer = decision(audio.pause);
  const playSize = clipPlaySize(windowHeight);
  const play = (
    <PodcastPlayButtonSurface
      appearance="bare"
      size={playSize}
      isPlaying={f.playing}
      isBuffering={!f.ready && !f.error}
      showRetry={f.error}
      disabled={!f.ready && !f.error}
      label={t(
        f.error
          ? "podcast:review.mobile.reloadAudio"
          : !f.ready
            ? "player:status.loadingAudio"
            : f.playing
              ? "podcast:clip.pause"
              : "podcast:clip.play",
      )}
      onPress={() => {
        if (f.error) audio.retry();
        else void audio.play();
      }}
    />
  );
  const replay = (
    <Button
      kind="utility"
      label={t("podcast:review.replay")}
      icon={RotateCcw}
      disabled={!f.ready}
      action={() => void audio.play(true)}
    />
  );
  const rateLabel = `${formatter.formatNumber(rate)}×`;
  const waveformControls = (
    <View testID="clip-utilities" style={st.waveActions}>
      {!hasWords && (
        <Button
          id="transcript-retry"
          kind="utility"
          label={t("podcast:review.mobile.retryTranscript")}
          icon={RefreshCw}
          busy={transcriptBusy}
          action={() => void revealTranscript()}
        />
      )}
      <Button
        id="clip-loop"
        kind="utility"
        label={loopLabel}
        expanded={loop.stage !== "off"}
        icon={
          <ABLoopIcon
            mark={loopActive ? "AB" : awaitingB ? "B" : "A"}
            color={
              loop.stage === "off" ? colors.text.secondary : colors.text.primary
            }
            size={20}
          />
        }
        disabled={
          !loopActive &&
          (!f.ready || clip.duration_seconds < minClipLoopSeconds)
        }
        cancel={{ label: t("common:actions.cancel"), action: audio.closeLoop }}
        action={() => void activateLoopOrSeek()}
      />
    </View>
  );
  return (
    <View style={st.card}>
      <ScrollView
        ref={page}
        testID="review-page-scroll"
        style={st.page}
        contentContainerStyle={st.workspace}
        onLayout={({
          nativeEvent: {
            layout: { height, width },
          },
        }) => setViewport({ height, width })}
        scrollEnabled={!readerOpen || readerMaxHeight === undefined}
        alwaysBounceVertical={false}
        scrollEventThrottle={16}
        onScroll={({ nativeEvent }) => {
          pageOffset.current = nativeEvent.contentOffset.y;
        }}
        onScrollBeginDrag={() => {
          if (readerOpen) manuallyScrolled.current = true;
        }}
      >
        {hasWords && (
          <View style={st.passageArea}>
            {readerOpen ? (
              <SavedClipReadingPane
                clip={clip}
                activeSpan={active}
                nextSpan={next}
                height={readerMaxHeight}
                manual={manuallyScrolled}
                onContentHeight={setTextHeight}
                onInlinePassage={onInlinePassage}
              />
            ) : (
              <ClipTranscriptPreview
                clip={clip}
                compact={(readerMaxHeight ?? 0) < 225 * fontScale}
                fontScale={fontScale}
                onReveal={revealTranscript}
              />
            )}
          </View>
        )}
        <View style={hasWords ? st.waveAfterPassage : undefined}>
          <ClipWaveform
            duration={clip.duration_seconds}
            position={f.position}
            playing={f.playing}
            peaks={audio.peaks}
            height={waveHeight}
            onClockHeight={setClock}
            controls={waveformControls}
            onTap={activateLoopOrSeek}
            onSeek={audio.seek}
            disabled={!f.ready}
            label={awaitingB ? loopLabel : t("player:actions.seekAudio")}
            formatValue={seconds}
            formatTime={clipClock}
            onStep={audio.nudge}
            loop={loop}
          />
        </View>
      </ScrollView>
      <TaskBlock
        testID="listening-controls"
        style={[st.transport, windowHeight < 460 && st.compactTransport]}
      >
        <ActionRail
          style={st.transportScroller}
          contentContainerStyle={[
            st.playRow,
            {
              minWidth: Math.max(
                viewport.width,
                playSize + 4 * clipControlTarget,
              ),
            },
          ]}
        >
          <View style={st.transportSlot}>{replay}</View>
          <View style={st.transportSlot}>{nudge(-1)}</View>
          <View style={[st.transportSlot, { minWidth: playSize }]}>{play}</View>
          <View style={st.transportSlot}>{nudge(1)}</View>
          <View style={st.transportSlot}>
            <StyledPressable
              accessibilityRole="button"
              accessibilityLabel={t("podcast:player.playbackSpeed", {
                rate: rateLabel,
              })}
              accessibilityState={{ disabled: !f.ready }}
              disabled={!f.ready}
              onPress={cycleSpeed}
              style={({ pressed }) => [
                st.rateTarget,
                pressed && st.iconPressed,
                !f.ready && st.disabled,
              ]}
            >
              <Text style={st.rateLabel} numberOfLines={1} adjustsFontSizeToFit>
                {formatter.formatNumber(rate, { minimumFractionDigits: 1 })}×
              </Text>
            </StyledPressable>
          </View>
        </ActionRail>
      </TaskBlock>
      {footer && (
        <View testID="clip-decision" style={st.decision}>
          {footer}
        </View>
      )}
    </View>
  );
}
