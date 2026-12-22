/** Feature-led variants of selected home concept 1. Storybook only.
 * All learning content is original fixture copy. Audio and conversation are
 * explicitly simulated; no microphone, provider, or account mutation is used. */
import { useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  Headphones,
  ListChecks,
  MessageCircle,
  Pause,
  Play,
  Plus,
  Search,
  type LucideIcon,
} from "lucide-react";
import { Button } from "../../components/ui";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";
import { NewUserHomePrototype } from "./NewUserHome.prototype";

const features = [
  {
    name: "Sentence Study",
    icon: ListChecks,
    title: "One sentence. A little more understanding.",
    description:
      "Take a sentence apart, find the useful phrases, and put the meaning back together. Start small. Understand more.",
    action: "Explore one sentence",
    caption: "A guided sample · About 2 minutes",
    premise:
      "Demonstrate focused comprehension before asking the learner to choose a book.",
    needs:
      "A bundled sentence and staged explanations. Connect completion to the existing Sentence Study flow; no pre-existing review queue is needed.",
  },
  {
    name: "Podcast listening",
    icon: Headphones,
    title: "A new voice. A little more understanding.",
    description:
      "Listen to a short conversation, follow the transcript, and catch the phrase you almost missed.",
    action: "Try a short listen",
    caption: "A sample conversation · No subscription needed",
    premise:
      "Let learners experience transcript-backed listening before subscribing to a show.",
    needs:
      "A licensed or original bundled audio clip with a transcript. The mock below is silent; production needs real media and the existing intensive-listening player.",
  },
  {
    name: "Voice conversation",
    icon: MessageCircle,
    title: "Your first words are enough to begin.",
    description:
      "Step into an everyday conversation. Take your time, try a reply, and find a little more confidence along the way.",
    action: "Try a café conversation",
    caption: "A friendly first scenario · Go at your own pace",
    premise:
      "Offer immediate speaking practice without requiring a content library.",
    needs:
      "Configured realtime conversation service and a just-in-time microphone permission flow. This preview uses a scripted reply and never accesses a microphone.",
  },
  {
    name: "Audiobooks",
    icon: BookOpen,
    title: "Let a story carry you into English.",
    description:
      "Settle into the opening of a story. Follow along at your own pace and pick up exactly where you leave off.",
    action: "Try the opening chapter",
    caption: "A short story sample · No book to add first",
    premise:
      "Introduce longer-form listening and the shared resume cursor, with less exercise-like interaction.",
    needs:
      "A bundled original or licensed audiobook excerpt, aligned text, and the existing audiobook player. Silent playback states here are illustrative; no real progress is persisted.",
  },
  {
    name: "Words in context",
    icon: Search,
    title: "Make sense of the words in your world.",
    description:
      "Meet a phrase inside a real sentence. Explore what it means here, ask a little more, and keep it for later.",
    action: "Explore a phrase in context",
    caption: "A sample scene · One useful expression",
    premise:
      "Show the contextual lookup conversation as the first moment of value.",
    needs:
      "A bundled scene and original explanation. Real follow-ups must use the existing scene-scoped lookup flow, dictionary resources, and configured AI service—not the standalone dictionary.",
  },
  {
    name: "Your own text",
    icon: Plus,
    title: "Something you love. Something worth learning.",
    description:
      "An article you saved. A note from work. A few lines you want to understand. Bring your English into your learning.",
    action: "Try it with my text",
    caption: "Paste a few lines · Start with what interests you",
    premise:
      "Activate learners through personal relevance, with direct input on the home page.",
    needs:
      "The existing private plain-text import flow and its validation. This preview only renders entered text locally; it creates no source or learning record.",
  },
] as const;
const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas";
const previewPanel =
  "overflow-hidden rounded-[2rem] border border-border-default bg-surface-card shadow-soft";

function SamplePanel({
  title,
  icon: Icon,
  badge,
  children,
}: {
  title: string;
  icon: LucideIcon;
  badge: string;
  children: ReactNode;
}) {
  return (
    <section className={previewPanel} aria-label={title}>
      <div className="flex items-center justify-between gap-3 border-b border-border-default px-6 py-4">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Icon aria-hidden="true" className="h-4 w-4" />
          {title}
        </span>
        <span className="text-xs text-text-muted">{badge}</span>
      </div>
      <div className="p-6 sm:p-8">{children}</div>
    </section>
  );
}

function SentenceSample({ started }: { started: boolean }) {
  const [step, setStep] = useState(0);
  const [saved, setSaved] = useState(false);
  const stage = started ? step + 1 : 0;
  return (
    <SamplePanel
      icon={ListChecks}
      title="A sentence worth noticing"
      badge="Sample · 2 min"
    >
      <div
        className="mb-6 flex items-center gap-2"
        aria-label={`Stage ${stage + 1} of 3`}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className={`h-1.5 flex-1 rounded-full ${i <= stage ? "bg-action-primary-bg" : "bg-surface-raised"}`}
          />
        ))}
      </div>
      <p dir="ltr" lang="en" className="font-serif text-2xl leading-relaxed">
        By the time Maya arrived, the rain had stopped.
      </p>
      <div className="mt-6 rounded-2xl bg-surface-raised p-5">
        <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
          {stage === 0
            ? "Notice the sequence"
            : stage === 1
              ? "Find the useful phrase"
              : "Put it together"}
        </p>
        <p className="mt-3 text-sm leading-relaxed">
          {stage === 0
            ? "Which happened first: Maya arriving, or the rain stopping?"
            : stage === 1
              ? "“By the time” connects two events. The rain stopped first; Maya arrived after."
              : "“Had stopped” points to the earlier event. The sentence brings the two moments together."}
        </p>
      </div>
      {started ? (
        <div className="mt-5">
          <Button
            type="button"
            variant="secondary"
            onClick={() => (stage === 1 ? setStep(1) : setSaved(true))}
            disabled={saved}
          >
            {stage === 1
              ? "See how it fits together"
              : saved
                ? "Sentence saved in preview"
                : "Keep this sentence"}
          </Button>
          <p role="status" className="mt-3 text-xs text-text-muted">
            {saved
              ? "Ready to revisit in this preview. Your real review queue is unchanged."
              : "Read → understand → keep something useful."}
          </p>
        </div>
      ) : (
        <p className="mt-5 text-xs text-text-muted">
          A small step through meaning, phrases, and structure.
        </p>
      )}
    </SamplePanel>
  );
}

function PodcastSample({ started }: { started: boolean }) {
  const [paused, setPaused] = useState(false);
  const [transcript, setTranscript] = useState(false);
  return (
    <SamplePanel
      icon={Headphones}
      title="Small talk, real English"
      badge="Sample clip"
    >
      <div className="flex items-center gap-4">
        <span className="rounded-2xl bg-action-primary-bg/10 p-5">
          <Headphones
            aria-hidden="true"
            className="h-8 w-8 text-action-primary-bg"
          />
        </span>
        <div>
          <h2 className="text-xl font-bold">A change of plans</h2>
          <p className="mt-1 text-sm text-text-secondary">
            Two friends · Everyday conversation
          </p>
        </div>
      </div>
      <div
        aria-hidden="true"
        className="my-7 flex h-16 items-center justify-between gap-1"
      >
        {[
          14, 24, 38, 20, 48, 60, 32, 18, 46, 54, 28, 64, 42, 22, 50, 36, 16,
          30, 46, 20, 36, 56, 30, 16,
        ].map((height, i) => (
          <span
            key={i}
            style={{ height }}
            className={`w-1.5 rounded-full ${started && i < 9 ? "bg-action-primary-bg" : "bg-action-primary-bg/20"}`}
          />
        ))}
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-text-muted">
          {started ? "00:12" : "00:00"} / 00:45
        </p>
        {started ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setPaused(!paused)}
          >
            {paused ? (
              <Play aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Pause aria-hidden="true" className="h-4 w-4" />
            )}
            {paused ? "Resume preview" : "Pause preview"}
          </Button>
        ) : (
          <span className="text-xs text-text-muted">
            A little listening goes a long way
          </span>
        )}
      </div>
      <div className="mt-6 rounded-2xl bg-surface-raised p-5">
        {transcript ? (
          <p dir="ltr" lang="en" className="font-serif text-lg leading-relaxed">
            “Shall we grab a coffee?”
            <br />
            “Sounds good. I could use a break.”
          </p>
        ) : (
          <p className="text-sm text-text-secondary">
            Listen once. Then uncover the words you missed.
          </p>
        )}
        <Button
          type="button"
          variant="text"
          className="mt-3"
          onClick={() => setTranscript(!transcript)}
        >
          {transcript ? "Hide transcript" : "Show transcript"}
        </Button>
      </div>
      {started && (
        <p role="status" className="mt-4 text-xs text-text-muted">
          Silent playback simulation · Audio is not included in this design
          preview.
        </p>
      )}
    </SamplePanel>
  );
}

function ConversationSample({ started }: { started: boolean }) {
  const [replied, setReplied] = useState(false);
  return (
    <SamplePanel
      icon={MessageCircle}
      title="A little café conversation"
      badge="Sample scenario"
    >
      <p className="mb-6 text-xs font-semibold uppercase tracking-wider text-text-muted">
        Your role · Ordering something to drink
      </p>
      <div className="max-w-[90%] rounded-2xl rounded-es-md bg-surface-raised p-5">
        <p className="mb-2 text-xs font-semibold text-text-muted">Barista</p>
        <p dir="ltr" lang="en" className="font-serif text-xl leading-relaxed">
          Hi there! What can I get for you today?
        </p>
      </div>
      {replied ? (
        <>
          <div className="ms-auto mt-4 max-w-[90%] rounded-2xl rounded-ee-md bg-action-primary-bg/10 p-5">
            <p className="mb-2 text-xs font-semibold">Your sample reply</p>
            <p dir="ltr" lang="en" className="text-sm">
              Could I have a small coffee, please?
            </p>
          </div>
          <div role="status" className="mt-4 rounded-2xl bg-surface-raised p-5">
            <p className="text-xs font-semibold text-text-muted">Barista</p>
            <p className="mt-2 text-sm">
              Of course. Would you like anything else?
            </p>
          </div>
        </>
      ) : (
        <div className="mt-6 rounded-2xl border border-dashed border-border-default p-5">
          <p className="text-xs text-text-muted">
            A little help, if you need it
          </p>
          <p dir="ltr" lang="en" className="mt-2 text-sm font-semibold">
            “Could I have …, please?”
          </p>
        </div>
      )}
      {started && (
        <Button
          type="button"
          fullWidth
          variant="secondary"
          className="mt-5"
          disabled={replied}
          onClick={() => setReplied(true)}
        >
          {replied ? "First exchange complete" : "Use suggested reply"}
        </Button>
      )}
      <p className="mt-5 text-xs leading-relaxed text-text-muted">
        {started
          ? "Scripted preview · No microphone or AI service is used."
          : "A familiar situation. Plenty of room to find your words."}
      </p>
    </SamplePanel>
  );
}

function AudiobookSample({ started }: { started: boolean }) {
  const [follow, setFollow] = useState(false);
  const [paused, setPaused] = useState(false);
  return (
    <SamplePanel
      icon={BookOpen}
      title="The long way home"
      badge="Original sample"
    >
      <div className="flex gap-6">
        <div className="flex min-h-40 w-28 shrink-0 flex-col justify-between rounded-xl border border-border-default bg-action-primary-bg/10 p-4 shadow-soft">
          <BookOpen aria-hidden="true" className="h-5 w-5" />
          <span className="font-serif text-xl leading-tight">
            The long
            <br />
            way home
          </span>
        </div>
        <div className="flex flex-col justify-center">
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
            Chapter one
          </p>
          <h2 className="mt-3 text-xl font-bold">An unexpected detour</h2>
          <p className="mt-2 text-sm text-text-secondary">
            Take the scenic route into a story.
          </p>
        </div>
      </div>
      <div className="mt-7 h-1.5 overflow-hidden rounded-full bg-surface-raised">
        <div
          className={`h-full bg-action-primary-bg ${started ? "w-1/4" : "w-0"}`}
        />
      </div>
      <div className="mt-2 flex justify-between text-xs text-text-muted">
        <span>{started ? "00:30" : "00:00"}</span>
        <span>02:00 sample</span>
      </div>
      <div className="mt-5 flex flex-wrap gap-3">
        {started && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setPaused(!paused)}
          >
            {paused ? (
              <Play aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Pause aria-hidden="true" className="h-4 w-4" />
            )}
            {paused ? "Resume preview" : "Pause preview"}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={() => setFollow(!follow)}
        >
          {follow ? "Hide story text" : "Follow the story text"}
        </Button>
      </div>
      {follow && (
        <p
          dir="ltr"
          lang="en"
          className="mt-5 rounded-2xl bg-surface-raised p-5 font-serif text-lg leading-relaxed"
        >
          The bus was late, so Nina decided to walk. Along the way, she
          discovered a quiet park.
        </p>
      )}
      <p role="status" className="mt-5 text-xs leading-relaxed text-text-muted">
        {started
          ? "Silent player simulation · No audio or real listening progress is created."
          : "Listen for the story. Follow the words when you want to."}
      </p>
    </SamplePanel>
  );
}

function LookupSample({ started }: { started: boolean }) {
  const [why, setWhy] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <SamplePanel
      icon={Search}
      title="Meaning, right where you need it"
      badge="Sample scene"
    >
      <p dir="ltr" lang="en" className="font-serif text-xl leading-relaxed">
        We ran for the train, but we didn’t{" "}
        <span className="rounded bg-action-primary-bg/10 px-1 text-action-primary-bg">
          make it
        </span>
        .
      </p>
      <div className="mt-6 rounded-2xl bg-surface-raised p-5">
        <div className="flex items-center gap-2">
          <h2 className="font-serif text-2xl font-bold">make it</h2>
          <span className="text-xs text-text-muted">phrase</span>
        </div>
        <p className="mt-3 text-sm leading-relaxed">
          Here, it means to arrive in time. They missed the train.
        </p>
        <p className="mt-3 text-xs text-text-muted">
          Meaning changes with the sentence around it.
        </p>
      </div>
      {started && (
        <>
          <Button
            type="button"
            variant="outline"
            className="mt-4"
            aria-expanded={why}
            onClick={() => setWhy(!why)}
          >
            Why doesn’t it mean “create”?
          </Button>
          {why && (
            <p
              role="status"
              className="mt-4 rounded-2xl border border-border-default p-4 text-sm leading-relaxed"
            >
              “Make” can mean create, but “make it” is an expression. Running
              for a train tells us the goal was to arrive before it left.
            </p>
          )}
          <Button
            type="button"
            variant="secondary"
            className="mt-4"
            disabled={saved}
            onClick={() => setSaved(true)}
          >
            {saved ? (
              <Check aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Plus aria-hidden="true" className="h-4 w-4" />
            )}
            {saved ? "Phrase saved in preview" : "Keep this phrase"}
          </Button>
        </>
      )}
      <p className="mt-5 text-xs text-text-muted">
        {started
          ? "Original, scripted explanations · Nothing is saved to your account."
          : "Go beyond a definition. Understand the scene."}
      </p>
    </SamplePanel>
  );
}

function TextSample({
  started,
  text,
  setText,
}: {
  started: boolean;
  text: string;
  setText: (value: string) => void;
}) {
  return (
    <SamplePanel icon={Plus} title="A little of your world" badge="Your text">
      {started ? (
        <>
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
            Your reading preview
          </p>
          <p
            dir="ltr"
            lang="en"
            className="mt-5 max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-serif text-xl leading-relaxed"
          >
            {text}
          </p>
          <p role="status" className="mt-5 text-xs text-text-muted">
            Preview only · No source has been created.
          </p>
        </>
      ) : (
        <>
          <label
            htmlFor="feature-home-text"
            className="block text-sm font-semibold"
          >
            What would you like to understand?
          </label>
          <textarea
            id="feature-home-text"
            dir="ltr"
            lang="en"
            rows={6}
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Paste a few lines of English…"
            className={`mt-4 w-full rounded-2xl border border-border-default bg-surface-canvas p-4 text-base text-text-primary placeholder:text-text-muted ${focus}`}
          />
          <Button
            type="button"
            variant="text"
            className="mt-3"
            onClick={() =>
              setText(
                "I came across an interesting article on my way to work. It made me see an everyday problem in a different light.",
              )
            }
          >
            Use an example instead
          </Button>
          <p className="mt-5 text-xs text-text-muted">
            Start with a short passage. You can add more later.
          </p>
        </>
      )}
    </SamplePanel>
  );
}

export function NewUserHomeFeaturesPrototype({
  feature = 0,
  onFeatureChange,
}: {
  feature?: number;
  onFeatureChange?: (value: number) => void;
}) {
  const selected = features[feature] ?? features[0];
  const [started, setStarted] = useState(false);
  const [text, setText] = useState("");
  const [notes, setNotes] = useState(false);
  const [session, setSession] = useState(0);
  const Icon = selected.icon;
  const reset = () => {
    setStarted(false);
    setSession(session + 1);
  };
  const start = () => {
    if (feature === 5 && !text.trim()) {
      document.getElementById("feature-home-text")?.focus();
      return;
    }
    setStarted(true);
  };
  const secondary = feature === 0 ? [1, 5] : [0, feature === 5 ? 2 : 5];
  const content = (
    <div data-home-feature={feature}>
      <div className="grid items-center gap-10 py-8 lg:grid-cols-[1.05fr_1fr] lg:gap-16 lg:py-14">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
            Welcome to NoQuitLingo
          </p>
          <h1 className="mt-3 text-3xl font-bold leading-tight tracking-tight sm:text-4xl">
            {selected.title}
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-text-secondary">
            {selected.description}
          </p>
          <Button
            type="button"
            size="lg"
            className="mt-8"
            onClick={started ? reset : start}
          >
            {started ? "Start this preview again" : selected.action}
            <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
          </Button>
          <p className="mt-4 text-sm text-text-muted">{selected.caption}</p>
          {started && (
            <p
              role="status"
              className="mt-5 inline-flex items-center gap-2 text-sm font-semibold"
            >
              <Icon aria-hidden="true" className="h-4 w-4" />
              Your sample is ready to explore.
            </p>
          )}
        </div>
        <div className="relative">
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-[2rem] bg-action-primary-bg/5 sm:-inset-4 sm:-rotate-3"
          />
          <div className="relative" key={session}>
            {feature === 0 ? (
              <SentenceSample started={started} />
            ) : feature === 1 ? (
              <PodcastSample started={started} />
            ) : feature === 2 ? (
              <ConversationSample started={started} />
            ) : feature === 3 ? (
              <AudiobookSample started={started} />
            ) : feature === 4 ? (
              <LookupSample started={started} />
            ) : (
              <TextSample started={started} text={text} setText={setText} />
            )}
          </div>
        </div>
      </div>
      <section className="mt-8 border-t border-border-default pt-6">
        <h2 className="text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
          Or start with something else you enjoy
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {secondary.map((index) => {
            const item = features[index];
            const ItemIcon = item.icon;
            return (
              <button
                type="button"
                key={item.name}
                onClick={() => onFeatureChange?.(index)}
                className={`flex w-full items-center gap-4 rounded-2xl p-4 text-start hover:bg-surface-raised ${focus}`}
              >
                <span className="rounded-xl border border-border-default bg-surface-canvas p-3">
                  <ItemIcon
                    aria-hidden="true"
                    className="h-5 w-5 text-text-secondary"
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{item.name}</span>
                  <span className="mt-1 block text-sm text-text-secondary">
                    {item.caption}
                  </span>
                </span>
                <ForwardArrowIcon
                  aria-hidden="true"
                  className="h-4 w-4 text-text-muted"
                />
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
  const review = (
    <div className="mx-auto max-w-6xl">
      {notes && (
        <div className="mb-4 max-h-40 max-w-3xl overflow-y-auto text-sm leading-relaxed">
          <p>{selected.premise}</p>
          <p className="mt-2 text-text-secondary">To ship: {selected.needs}</p>
          <p className="mt-2 text-xs text-text-muted">
            Empty account fixture · Concept 1 layout · Local interactions only.
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
            Feature exploration · {feature + 1} of 6
          </p>
          <p className="text-sm font-semibold">{selected.name}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={notes}
            onClick={() => setNotes(!notes)}
          >
            Design notes
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Previous functionality"
            onClick={() => onFeatureChange?.((feature + 5) % 6)}
          >
            <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Next functionality"
            onClick={() => onFeatureChange?.((feature + 1) % 6)}
          >
            <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
  return (
    <NewUserHomePrototype
      variant={1}
      homeContent={content}
      reviewContent={review}
    />
  );
}
