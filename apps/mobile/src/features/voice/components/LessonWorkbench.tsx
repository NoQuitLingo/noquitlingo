import { useEffect } from "react";
import { Text, View } from "react-native";
import { useAudioPlayer } from "expo-audio";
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
    const update = () => {
      if (!restored && p.isLoaded) {
        restored = true;
        if (lesson.resume > 0 && p.duration > 0)
          void p.seekTo(Math.min(lesson.resume, p.duration)).catch(() => {});
      }
      owner.observe();
    };
    const detach = owner.attach(lesson, {
      observe: () => ({
        ready: p.isLoaded && p.duration > 0,
        playing: p.playing,
        position: p.currentTime,
        duration: p.duration,
        speed: p.playbackRate,
      }),
      play: () => p.play(),
      pause: () => p.pause(),
      seek: (s) => p.seekTo(s, 0, 0),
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
