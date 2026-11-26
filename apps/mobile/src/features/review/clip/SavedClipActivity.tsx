import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { X, RotateCcw, RefreshCw } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { PodcastReviewClipResponse } from "@lumoralingo/api";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { useClipFailureNotice } from "./useClipFailureNotice";
import { PodcastTranscriptIcon } from "../../podcast/PodcastControlIcons";
import { PodcastPlaybackSpeedControl } from "../../podcast/PodcastPlaybackSpeedControl";
import { getPodcastSpeedSteps } from "../../podcast/playerControls";
import { usePodcastPlayerAdjustment } from "../../podcast/usePodcastPlayerAdjustment";
import { PodcastPlayButtonSurface } from "../../podcast/PodcastPlayButtonSurface";
import { ClipButton as Button, ClipLoopFlag } from "./ClipButton";
import { ClipWaveform } from "./ClipWaveform";
import { ClipTranscriptPreview } from "./ClipTranscriptPreview";
import { styles } from "./styles";
import {
  clipClockMinHeight,
  clipPlaySize,
  fitClipWorkspace,
  waveformLead,
  workspaceInset,
} from "./clipWorkspaceLayout";
import { TaskBlock, ReaderFrame } from "./TaskMotion";
import {
  minClipLoopSeconds,
  useSavedClipAudio,
  type ClipMemory,
} from "./useSavedClipAudio";

const loopActionLabels = {
  off: "podcast:review.mobile.setUpLoop",
  setA: "player:loop.setA",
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

function ReadingPane({
  clip,
  height,
  onContentHeight,
  onInlinePassage,
}: {
  clip: PodcastReviewClipResponse;
  height: number | undefined;
  onContentHeight: (height: number) => void;
  onInlinePassage: (y: number) => void;
}) {
  const st = useThemedStyles(styles),
    scroll = useRef<ScrollView>(null);
  const target = useRef<{ y: number; height: number } | null>(null),
    viewport = useRef(0),
    content = useRef(0),
    placed = useRef(0),
    userScrolled = useRef(false);
  function revealSelected() {
    if (
      userScrolled.current ||
      !target.current ||
      !scroll.current ||
      !content.current ||
      !viewport.current ||
      placed.current === viewport.current
    )
      return;
    const { y, height: passageHeight } = target.current;
    placed.current = viewport.current;
    scroll.current.scrollTo({
      y: Math.max(
        0,
        Math.min(
          content.current - viewport.current,
          y - Math.max(0, (viewport.current - passageHeight) / 2),
        ),
      ),
      animated: false,
    });
  }
  const words = (
    <>
      {clip.previous_context?.trim() ? (
        <Text style={st.context}>{clip.previous_context}</Text>
      ) : null}
      <View
        testID="selected-passage"
        style={st.passage}
        onLayout={({ nativeEvent: { layout } }) => {
          target.current = layout;
          if (height === undefined) onInlinePassage(layout.y);
          else revealSelected();
        }}
      >
        <Text selectable style={st.selectedText}>
          {clip.transcript}
        </Text>
      </View>
      {clip.next_context?.trim() ? (
        <Text style={st.context}>{clip.next_context}</Text>
      ) : null}
    </>
  );
  return (
    <ReaderFrame testID="passage-reader">
      {height === undefined ? (
        <View
          style={st.readerInner}
          onLayout={({ nativeEvent: { layout } }) =>
            onContentHeight(layout.height)
          }
        >
          {words}
        </View>
      ) : (
        <ScrollView
          ref={scroll}
          testID="clip-reader-scroll"
          style={{ maxHeight: height, flexGrow: 0 }}
          nestedScrollEnabled
          alwaysBounceVertical={false}
          onContentSizeChange={(_width, h) => {
            content.current = h;
            onContentHeight(h);
            revealSelected();
          }}
          onLayout={({ nativeEvent: { layout } }) => {
            viewport.current = layout.height;
            revealSelected();
          }}
          onScrollBeginDrag={() => {
            userScrolled.current = true;
          }}
          contentContainerStyle={st.readerInner}
        >
          {words}
        </ScrollView>
      )}
    </ReaderFrame>
  );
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
    { t, formatter } = useI18n();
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
  const transcriptFlight = useRef(false);
  const [retryingTranscript, setRetryingTranscript] = useState(false);
  const transcriptBusy = !hasWords && (refreshing || retryingTranscript);
  useEffect(() => {
    if (readerOpen) {
      onAssistance("transcript");
      if (hasContext) onAssistance("context");
    }
  }, [readerOpen, hasContext, onAssistance]);
  const [viewport, setViewport] = useState(0),
    [clock, setClock] = useState(0),
    [textHeight, setTextHeight] = useState(0);
  const page = useRef<ScrollView>(null),
    reveal = useRef(read);
  const { waveHeight, readerMaxHeight } = fitClipWorkspace(
    viewport || 360,
    (clock || clipClockMinHeight * Math.max(1, fontScale)) +
      (hasWords ? waveformLead : 0),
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
  const {
    activeAdjustment,
    expandAdjustmentControl,
    collapseAdjustmentControl,
    resetAdjustmentAutoFold,
  } = usePodcastPlayerAdjustment();
  const speedOpen = activeAdjustment === "speed" && f.ready;
  const speedSteps = getPodcastSpeedSteps(rate);
  const changeSpeed = (direction: -1 | 1) => {
    if (!f.ready) return;
    resetAdjustmentAutoFold();
    // Read the last applied rate so rapid taps don't repeat a stale render's step.
    const { current, slower, faster } = getPodcastSpeedSteps(memory.rate);
    const next = direction < 0 ? slower : faster;
    if (next === current) return;
    audio.setRate(next);
    setRate(next);
    if (current >= 1 && next < 1) onAssistance("slow_playback");
  };
  const toggleTranscript = useCallback(async () => {
    collapseAdjustmentControl();
    if (!hasWords && (transcriptFlight.current || refreshing)) return;
    const open = !readerOpen;
    reveal.current = open;
    memory.reader = open;
    setRead(open);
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
  }, [
    collapseAdjustmentControl,
    hasWords,
    memory,
    onReloadTranscript,
    readerOpen,
    refreshing,
  ]);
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
      action={() => {
        collapseAdjustmentControl();
        void audio.nudge(sign);
      }}
    />
  );
  const { loop } = audio;
  const mark =
    loop.stage === "setA" ? "A" : loop.stage === "setB" ? "B" : undefined;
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
  const play = (
    <PodcastPlayButtonSurface
      appearance="bare"
      size={clipPlaySize(windowHeight)}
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
        collapseAdjustmentControl();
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
      action={() => {
        collapseAdjustmentControl();
        void audio.play(true);
      }}
    />
  );
  const speed = (
    <PodcastPlaybackSpeedControl
      compact
      expanded={speedOpen}
      disabled={!f.ready}
      rate={rate}
      rateLabel={`${formatter.formatNumber(rate)}×`}
      canDecrease={rate > speedSteps.slower}
      canIncrease={rate < speedSteps.faster}
      onExpand={() => expandAdjustmentControl("speed")}
      onCollapse={collapseAdjustmentControl}
      onDecrease={() => changeSpeed(-1)}
      onIncrease={() => changeSpeed(1)}
    />
  );
  return (
    <View style={st.cardStack}>
      <View style={[st.page, st.card]}>
        <ScrollView
          ref={page}
          testID="review-page-scroll"
          style={st.page}
          contentContainerStyle={[st.workspace, st.cardContent]}
          onLayout={({ nativeEvent: { layout } }) => setViewport(layout.height)}
          scrollEnabled={!readerOpen || readerMaxHeight === undefined}
          alwaysBounceVertical={false}
        >
          {hasWords && (
            <View style={st.passageArea}>
              {readerOpen ? (
                <ReadingPane
                  clip={clip}
                  height={readerMaxHeight}
                  onContentHeight={setTextHeight}
                  onInlinePassage={(y) => {
                    if (!reveal.current) return;
                    reveal.current = false;
                    page.current?.scrollTo({
                      y: Math.max(0, workspaceInset + y - 8),
                      animated: false,
                    });
                  }}
                />
              ) : (
                <ClipTranscriptPreview
                  clip={clip}
                  compact={(readerMaxHeight ?? 0) < 225 * fontScale}
                  fontScale={fontScale}
                  onReveal={toggleTranscript}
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
              onTap={activateLoopOrSeek}
              onSeek={audio.seek}
              disabled={!f.ready}
              label={mark ? loopLabel : t("player:actions.seekAudio")}
              formatValue={seconds}
              formatTime={clipClock}
              onStep={audio.nudge}
              loop={loop}
            />
          </View>
        </ScrollView>
      </View>
      <TaskBlock testID="listening-controls" style={[st.card, st.controls]}>
        <ScrollView
          testID="clip-utilities"
          horizontal
          bounces={false}
          overScrollMode="never"
          showsHorizontalScrollIndicator={false}
          style={st.actionScroller}
          contentContainerStyle={[
            st.actionRow,
            speedOpen && st.expandedSpeedRow,
          ]}
        >
          {replay}
          {speed}
          <Button
            id="transcript-toggle"
            kind="utility"
            label={t(
              !hasWords
                ? "podcast:review.mobile.retryTranscript"
                : readerOpen
                  ? "podcast:clip.hideTranscript"
                  : "podcast:clip.showTranscript",
            )}
            expanded={hasWords ? readerOpen : undefined}
            icon={
              hasWords ? (
                <PodcastTranscriptIcon checked={readerOpen} />
              ) : (
                RefreshCw
              )
            }
            busy={transcriptBusy}
            action={() => void toggleTranscript()}
          />
          <Button
            id="clip-loop"
            kind="utility"
            label={loopLabel}
            expanded={loop.stage !== "off"}
            icon={loop.stage === "active" ? X : <ClipLoopFlag mark={mark} />}
            disabled={
              loop.stage !== "active" &&
              (!f.ready || clip.duration_seconds < minClipLoopSeconds)
            }
            cancel={{
              label: t("common:actions.cancel"),
              action: audio.closeLoop,
            }}
            action={() => {
              collapseAdjustmentControl();
              void activateLoopOrSeek();
            }}
          />
        </ScrollView>
        <View style={st.playRow}>
          {nudge(-1)}
          {play}
          {nudge(1)}
        </View>
        {footer && (
          <View testID="clip-decision" style={st.decision}>
            {footer}
          </View>
        )}
      </TaskBlock>
    </View>
  );
}
