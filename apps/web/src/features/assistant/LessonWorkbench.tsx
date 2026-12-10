import { useEffect, useRef } from "react";
import {
  useLabWorkbench,
  type AssistantController,
  type AssistantLesson,
  type View,
} from "@lumoralingo/shared/assistant";
import { useToast } from "../../components/ui/Toast";
import { LabLessonChooser, LabToolBench } from "./LabPractice";
import { LabToolPicker } from "./LabToolPicker";

const button =
  "rounded-lg border border-border px-3 py-2 text-sm font-semibold disabled:opacity-50";
type Lesson = NonNullable<ReturnType<AssistantLesson["get"]>["lesson"]>;
function Audio({ lesson, owner }: { lesson: Lesson; owner: AssistantLesson }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current!;
    return owner.attach(lesson, {
      observe: () => ({
        ready: el.readyState >= 1 && el.duration > 0,
        playing: !el.paused && !el.ended,
        position: el.currentTime,
        duration: el.duration,
        speed: el.playbackRate,
      }),
      play: () => el.play(),
      pause: () => el.pause(),
      rate: (s) => {
        el.playbackRate = s;
      },
      seek: (s) => {
        el.currentTime = s;
      },
    });
  }, [lesson, owner]);
  return (
    <audio
      aria-label="Lesson player"
      ref={ref}
      controls
      preload="metadata"
      src={lesson.audio}
      className="w-full"
      onLoadedMetadata={(e) => {
        if (lesson.resume > 0)
          e.currentTarget.currentTime = Math.min(
            lesson.resume,
            e.currentTarget.duration,
          );
        owner.observe();
      }}
      onError={owner.observe}
      onTimeUpdate={owner.observe}
      onSeeked={owner.observe}
      onPlay={owner.observe}
      onPause={owner.observe}
      onRateChange={owner.observe}
    />
  );
}
export function LessonWorkbench({
  owner,
  controller,
  state,
}: {
  owner: AssistantLesson;
  controller: AssistantController;
  state: View;
}) {
  const { addToast } = useToast();
  const w = useLabWorkbench(owner, controller, state, (m) =>
    addToast(m, "warning"),
  );
  const v = w.view;
  return (
    <div className="space-y-3">
      {w.idle && <LabLessonChooser w={w} />}
      {v.lesson && (
        <div hidden={!!v.reader || !!v.statistics} className="space-y-2">
          <h2 className="font-semibold">{v.lesson.title}</h2>
          <Audio
            key={v.lesson.id + v.lesson.revision}
            owner={owner}
            lesson={v.lesson}
          />
          <button className={button} onClick={w.vocabulary}>
            {v.vocabulary ? "Close vocabulary" : "Open vocabulary"}
          </button>
          {v.vocabulary && (
            <ul aria-label="Lesson vocabulary">
              {v.vocabulary.length ? (
                v.vocabulary.map((s) => <li key={s}>{s}</li>)
              ) : (
                <li>No saved words.</li>
              )}
            </ul>
          )}
        </div>
      )}
      {(v.reader || v.statistics) && (
        <button className={button} onClick={() => owner.backToLesson()}>
          Back to lesson
        </button>
      )}
      {v.statistics ? (
        <section aria-label="Recorded study time">
          <h2>Recorded study time</h2>
          <p>
            {v.statistics.target.start_date} – {v.statistics.target.end_date} (
            {v.statistics.target.timezone}): {v.statistics.recorded_seconds}{" "}
            seconds
          </p>
        </section>
      ) : (
        w.sentence && (
          <section aria-label="Lesson reader">
            <h2 className="font-semibold">
              {v.reader?.title ?? "Transcript"} · Sentence {w.sentenceNumber}
            </h2>
            <p>{w.sentence}</p>
          </section>
        )
      )}
      {v.definition && (
        <section aria-label="Dictionary entry">
          <b>{v.definition.word}</b> · {v.definition.dictionary}
          <p>{v.definition.definition}</p>
        </section>
      )}
      <LabToolPicker
        state={state.state}
        actions={state.actions}
        selected={state.selected}
        controller={controller}
      />
      {w.idle && <LabToolBench w={w} />}
    </div>
  );
}
