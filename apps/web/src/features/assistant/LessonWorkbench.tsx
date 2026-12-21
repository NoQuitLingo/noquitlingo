import { useEffect, useRef } from "react";
import {
  useLabWorkbench,
  type AssistantController,
  type AssistantLesson,
  type View,
} from "@lumoralingo/shared/assistant";
import { useI18n } from "@lumoralingo/i18n/react";
import { useToast } from "../../components/ui/Toast";
import { LabLessonChooser, LabToolBench } from "./LabPractice";
import { LabToolPicker } from "./LabToolPicker";

const button =
  "rounded-lg border border-border px-3 py-2 text-sm font-semibold disabled:opacity-50";
type Lesson = NonNullable<ReturnType<AssistantLesson["get"]>["lesson"]>;
function Audio({ lesson, owner }: { lesson: Lesson; owner: AssistantLesson }) {
  const { t } = useI18n();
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
      aria-label={t("settings:liveAssistant.lab.player")}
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
  const { t, formatter } = useI18n();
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
            {v.vocabulary
              ? t("settings:liveAssistant.lab.closeVocabulary")
              : t("settings:liveAssistant.lab.openVocabulary")}
          </button>
          {v.vocabulary && (
            <ul aria-label={t("settings:liveAssistant.lab.vocabulary")}>
              {v.vocabulary.length ? (
                v.vocabulary.map((s) => <li key={s}>{s}</li>)
              ) : (
                <li>{t("settings:liveAssistant.lab.noWords")}</li>
              )}
            </ul>
          )}
        </div>
      )}
      {(v.reader || v.statistics) && (
        <button className={button} onClick={() => owner.backToLesson()}>
          {t("settings:liveAssistant.lab.back")}
        </button>
      )}
      {v.statistics ? (
        <section aria-label={t("settings:liveAssistant.lab.studyTime")}>
          <h2>{t("settings:liveAssistant.lab.studyTime")}</h2>
          <p>
            {v.statistics.target.start_date} – {v.statistics.target.end_date} (
            {v.statistics.target.timezone}):{" "}
            {formatter.formatDuration(v.statistics.recorded_seconds)}
          </p>
        </section>
      ) : (
        w.sentence && (
          <section aria-label={t("settings:liveAssistant.lab.reader")}>
            <h2 className="font-semibold">
              {v.reader?.title ?? t("player:actions.transcript")} ·{" "}
              {w.sentenceLabel}
            </h2>
            <p>{w.sentence}</p>
          </section>
        )
      )}
      {v.definition && (
        <section aria-label={t("settings:liveAssistant.lab.entry")}>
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
