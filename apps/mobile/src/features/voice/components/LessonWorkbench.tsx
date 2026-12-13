import { useEffect } from "react";
import { Platform, Text, View } from "react-native";
import { useAudioPlayer, type AudioStatus } from "expo-audio";
import {
  useLabWorkbench,
  type AssistantController,
  type AssistantLesson,
  type View as SessionView,
} from "@lumoralingo/shared/assistant";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { SettingsActionButton } from "../../settings/ExpoSettingsControls";
import { LabLessonChooser, LabToolBench } from "./LabPractice";
import { LabToolPicker } from "./LabToolPicker";

// Expo Audio schedules iOS session deactivation 100 ms after pause or EOF.
// On device it could still stop a new play at 133 ms. Let that release finish.
const IOS_PAUSE_SETTLE_MS = 200;

type Lesson = NonNullable<ReturnType<AssistantLesson["get"]>["lesson"]>;
function Transport({
  lesson,
  owner,
}: {
  lesson: Lesson;
  owner: AssistantLesson;
}) {
  const p = useAudioPlayer(lesson.audio, { updateInterval: 150 });
  useEffect(() => {
    let restored = false;
    let playAfter = 0;
    const markPause = () => {
      if (Platform.OS === "ios")
        playAfter = performance.now() + IOS_PAUSE_SETTLE_MS;
    };
    const observe = () => {
      // On Android p.isLoaded excludes STATE_ENDED, but the item is still seekable.
      const s = p.currentStatus;
      return {
        ready:
          s.isLoaded &&
          !s.error &&
          Number.isFinite(s.duration) &&
          s.duration > 0,
        ended:
          s.playbackState === "ended" ||
          (s.duration > 0 && s.currentTime >= s.duration),
        settling: playAfter > 0 && performance.now() < playAfter,
        playing: p.playing,
        position: s.currentTime,
        duration: s.duration,
        speed: s.playbackRate,
      };
    };
    const seek = (seconds: number) => {
      // ExoPlayer can retain play intent at EOF. Seeking alone must not restart it.
      if (Platform.OS === "android" && observe().ended) p.pause();
      return p.seekTo(seconds, 0, 0);
    };
    const update = (status?: AudioStatus) => {
      if (status?.didJustFinish) markPause();
      if (!restored) {
        const { ready, duration } = observe();
        if (ready) {
          restored = true;
          if (lesson.resume > 0)
            void seek(Math.min(lesson.resume, duration)).catch(() => {});
        }
      }
      owner.observe();
    };
    const detach = owner.attach(lesson, {
      observe,
      play: () => p.play(),
      pause: () => {
        p.pause();
        markPause();
      },
      seek,
      rate: (s) => p.setPlaybackRate(s),
    });
    const sub = p.addListener("playbackStatusUpdate", update);
    update();
    return () => {
      sub.remove();
      detach();
    };
  }, [lesson, owner, p]);
  return null;
}
export function LessonWorkbench({
  owner,
  controller,
  state,
}: {
  owner: AssistantLesson;
  controller: AssistantController;
  state: SessionView;
}) {
  const w = useLabWorkbench(owner, controller, state, (m) =>
    showNativeNotice({
      message: m,
      tone: "warning",
      dedupeKey: "lab-tool-check",
    }),
  );
  const v = w.view;
  return (
    <View className="gap-2">
      {w.idle && <LabLessonChooser w={w} />}
      {v.lesson && <Transport owner={owner} lesson={v.lesson} />}
      {v.lesson && !v.reader && !v.statistics && (
        <View className="gap-2">
          <Text className="font-semibold text-text-primary">
            {v.lesson.title}
          </Text>
          <Text
            accessibilityLabel="Lesson player"
            className="text-text-secondary"
          >
            {!v.transport?.ready
              ? "Loading lesson audio…"
              : `${v.transport.playing ? "Playing" : "Paused"} · ${v.transport.position.toFixed(1)} s · ${v.transport.speed}×`}
          </Text>
          <SettingsActionButton
            size="sm"
            label={v.vocabulary ? "Close vocabulary" : "Open vocabulary"}
            onPress={w.vocabulary}
          />
          {v.vocabulary && (
            <Text selectable className="text-text-primary">
              {v.vocabulary.join(" · ") || "No saved words."}
            </Text>
          )}
        </View>
      )}
      {(v.reader || v.statistics) && (
        <SettingsActionButton
          size="sm"
          label="Back to lesson"
          onPress={() => owner.backToLesson()}
        />
      )}
      {v.statistics ? (
        <Text selectable className="text-text-primary">
          Recorded study time · {v.statistics.target.start_date} –{" "}
          {v.statistics.target.end_date} ({v.statistics.target.timezone}):{" "}
          {v.statistics.recorded_seconds} seconds
        </Text>
      ) : (
        !!w.sentence && (
          <View>
            <Text className="font-semibold text-text-secondary">
              {v.reader?.title ?? "Transcript"} · Sentence {w.sentenceNumber}
            </Text>
            <Text selectable className="text-text-primary">
              {w.sentence}
            </Text>
          </View>
        )
      )}
      {v.definition && (
        <Text selectable className="text-text-primary">
          {v.definition.word} · {v.definition.dictionary}
          {"\n"}
          {v.definition.definition}
        </Text>
      )}
      <LabToolPicker
        state={state.state}
        actions={state.actions}
        selected={state.selected}
        controller={controller}
      />
      {w.idle && <LabToolBench w={w} />}
    </View>
  );
}
