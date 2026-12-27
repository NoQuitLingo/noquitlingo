/** Independent home design explorations after the fixed-hero concepts were
 * rejected. Storybook only: original sample content, local state, no services. */
import { useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  Coffee,
  Compass,
  Headphones,
  Leaf,
  MessageCircle,
  Pause,
  Play,
  Plus,
  Search,
  Lightbulb,
  TrainFront,
  User,
} from "lucide-react";
import { AppTopNavTabList } from "../../components/layout/AppTopNav";
import { AppTitlebarBrand } from "../../components/layout/AppTitlebarChrome";
import { Button, Input } from "../../components/ui";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";

const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas";
const designs = [
  {
    name: "The first edition",
    pattern:
      "An editorial front page: strong typography, open columns, and a story worth entering.",
    cost: "Requires maintained original or licensed starter stories. The front page should stay small and approachable.",
  },
  {
    name: "The listening lounge",
    pattern:
      "A full-width listening stage with a track list. The first screen already feels like a player.",
    cost: "Needs real sample audio and transcripts. Transport here is an explicitly silent simulation.",
  },
  {
    name: "The conversation room",
    pattern:
      "A conversation workspace with a scenario rail and replies in the center. Start by taking a turn.",
    cost: "A real voice session needs a configured service and microphone permission. This is a scripted text rehearsal.",
  },
  {
    name: "The reading desk",
    pattern:
      "An open document with its tools beside it. Learn the interface through one useful interaction.",
    cost: "Needs a bundled document and the production reader/lookup boundary. Custom text stays local in this mock.",
  },
  {
    name: "Follow a thread",
    pattern:
      "A topic-first discovery surface with an asymmetric grid. Curiosity chooses the activity.",
    cost: "Requires a small, maintained starter catalog. The collection is explicitly sample content, not user data.",
  },
  {
    name: "A few good minutes",
    pattern:
      "A short session with a time choice and a horizontal learning path. The home page becomes a place to do something.",
    cost: "Estimated durations are illustrative. No schedule, streak, or activity is persisted; guidance must stay optional.",
  },
] as const;
const story =
  "The city was still waking up when Lina left her apartment. She usually took the same route to work, but today she turned toward the river. A narrow path led past a row of trees. She came across a bench with a view of the water and sat down for a moment. Nothing important happened. For the first time all week, that felt like enough.";
function Kicker({ children }: { children: ReactNode }) {
  return (
    <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted">
      {children}
    </p>
  );
}
function Arrow() {
  return <ForwardArrowIcon aria-hidden="true" className="h-4 w-4 shrink-0" />;
}
function Reader({ title, onBack }: { title: string; onBack: () => void }) {
  const [saved, setSaved] = useState(false);
  const isWander = title === "Where a little wandering leads";
  return (
    <main className="mx-auto max-w-3xl px-6 pb-36 pt-10">
      <Button type="button" variant="ghost" onClick={onBack}>
        <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
        Back to explore
      </Button>
      <div className="mt-10 border-t border-border-default pt-8">
        <Kicker>Original sample · A short read</Kicker>
        <h1 className="mt-5 text-4xl font-bold tracking-tight">{title}</h1>
        <p
          dir="ltr"
          lang="en"
          className="mt-8 font-serif text-2xl leading-loose"
        >
          {isWander
            ? "On Sunday, Lina decided to wander through the old part of town. She had no map and no particular place to be. One street led to another, and eventually she found a small garden behind a library. She stayed there for a while, happy that she had left the morning unplanned."
            : story}
        </p>
        <div className="mt-8 border-s-2 border-action-primary-bg ps-5">
          <h2 className="text-xl">{isWander ? "wander" : "came across"}</h2>
          <p className="mt-2 text-sm text-text-secondary">
            {isWander
              ? "Move without a fixed route or destination."
              : "Found something by chance."}
          </p>
          <Button
            type="button"
            variant="secondary"
            className="mt-4"
            disabled={saved}
            onClick={() => setSaved(true)}
          >
            {saved ? "Saved in this preview" : "Keep this phrase"}
          </Button>
        </div>
        <p role="status" className="mt-6 text-xs text-text-muted">
          {saved
            ? "A useful phrase to revisit. Your account is unchanged."
            : "Sample content for exploring the design."}
        </p>
      </div>
    </main>
  );
}

function Edition() {
  const [article, setArticle] = useState<string | null>(null);
  if (article)
    return <Reader title={article} onBack={() => setArticle(null)} />;
  return (
    <main className="mx-auto max-w-7xl px-6 pb-36 pt-8 lg:px-12">
      <div className="flex flex-wrap justify-between gap-3 border-b border-text-primary pb-4">
        <Kicker>English, in good company</Kicker>
        <Kicker>Your first edition · Sample collection</Kicker>
      </div>
      <h1 className="border-b border-text-primary py-6 text-center text-5xl font-bold tracking-[-0.04em] sm:text-7xl lg:text-[94px]">
        A world worth reading.
      </h1>
      <div className="grid lg:grid-cols-[1.6fr_1fr]">
        <article className="border-b border-border-default py-8 lg:border-b-0 lg:border-e lg:pe-10">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold">01 / START HERE</span>
            <span className="h-px flex-1 bg-border-default" />
            <span className="text-xs text-text-muted">2 MIN READ</span>
          </div>
          <h2 className="mt-7 max-w-2xl text-4xl leading-[1.05] tracking-tight sm:text-6xl">
            The pleasure of
            <br />
            <em>a different way home.</em>
          </h2>
          <div className="mt-7 grid gap-6 sm:grid-cols-[1fr_1fr]">
            <p className="text-base leading-relaxed text-text-secondary">
              A familiar street. An unexpected turn. A small story about
              noticing what’s been there all along.
            </p>
            <p
              dir="ltr"
              lang="en"
              className="border-s border-border-default ps-5 font-serif text-lg leading-relaxed"
            >
              “Nothing important happened. For the first time all week, that
              felt like enough.”
            </p>
          </div>
          <Button
            type="button"
            size="lg"
            className="mt-8"
            onClick={() => setArticle("A different way home")}
          >
            Open the story
            <Arrow />
          </Button>
        </article>
        <aside className="py-8 lg:ps-10">
          <Kicker>A word to take with you</Kicker>
          <p className="mt-7 font-serif text-7xl italic tracking-tight">
            wander.
          </p>
          <p className="mt-4 max-w-xs text-base leading-relaxed text-text-secondary">
            To move without a fixed route.
            <br />A lovely way to find something new.
          </p>
          <button
            type="button"
            onClick={() => setArticle("Where a little wandering leads")}
            className={`mt-6 inline-flex items-center gap-3 border-b border-text-primary pb-2 text-sm font-semibold ${focus}`}
          >
            Meet it in a story
            <Arrow />
          </button>
          <div className="mt-8 border-t border-border-default pt-6">
            <Kicker>How this place works</Kicker>
            <p className="mt-3 text-sm leading-relaxed text-text-secondary">
              Read something that holds your attention. Explore a phrase. Keep
              what you want to remember.
            </p>
          </div>
        </aside>
      </div>
      <div className="grid border-t border-text-primary sm:grid-cols-3">
        {[
          "A moment by the river",
          "The things we almost miss",
          "A little space to think",
        ].map((title, i) => (
          <button
            type="button"
            key={title}
            onClick={() => setArticle(title)}
            className={`group flex items-start gap-5 border-b border-border-default py-6 text-start sm:border-b-0 sm:pe-6 ${focus}`}
          >
            <span className="font-serif text-4xl text-text-muted">
              0{i + 2}
            </span>
            <span>
              <span className="block text-xs uppercase tracking-wider text-text-muted">
                Sample reading
              </span>
              <span className="mt-2 block font-serif text-2xl">{title}</span>
            </span>
          </button>
        ))}
      </div>
    </main>
  );
}

const tracks = [
  {
    title: "A change of plans",
    kind: "Everyday conversation",
    length: "00:45",
    text: "‘Shall we grab a coffee?’ ‘Sounds good. I could use a break.’",
  },
  {
    title: "The long way home",
    kind: "A little storytelling",
    length: "02:00",
    text: "The bus was late, so Nina decided to walk. Along the way, she discovered a quiet park.",
  },
  {
    title: "One curious question",
    kind: "Ideas to think about",
    length: "01:20",
    text: "Why do familiar places feel different when we slow down? Perhaps we notice more of what was already there.",
  },
];
function Lounge() {
  const [track, setTrack] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [transcript, setTranscript] = useState(false);
  const current = tracks[track];
  return (
    <main className="pb-32">
      <section className="bg-action-primary-bg px-6 pb-10 pt-8 text-text-inverse lg:px-14">
        <div className="mx-auto max-w-6xl">
          <div className="flex items-center justify-between text-xs uppercase tracking-[0.18em]">
            <span>THE LISTENING LOUNGE</span>
            <span className="opacity-60">Sample sessions</span>
          </div>
          <div className="py-10 text-center">
            <h1 className="text-5xl font-bold tracking-tight sm:text-7xl">
              Find your rhythm.
            </h1>
            <p className="mt-4 text-base opacity-70">
              A voice to follow. A moment to settle in.
            </p>
          </div>
          <div className="mx-auto flex max-w-4xl items-center gap-5 sm:gap-10">
            <div
              aria-hidden="true"
              className="flex h-32 min-w-0 flex-1 items-center justify-between gap-1"
            >
              {[24, 46, 68, 40, 82, 112, 76, 48, 98, 62, 112, 42].map(
                (h, i) => (
                  <span
                    key={i}
                    style={{ height: h }}
                    className="w-1.5 rounded-full bg-text-inverse opacity-25 sm:w-2"
                  />
                ),
              )}
            </div>
            <button
              type="button"
              aria-label={
                playing ? "Pause listening preview" : "Start listening preview"
              }
              onClick={() => setPlaying(!playing)}
              className="flex h-24 w-24 shrink-0 items-center justify-center rounded-full bg-text-inverse text-action-primary-bg shadow-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-8 focus-visible:outline-text-inverse sm:h-32 sm:w-32"
            >
              {playing ? (
                <Pause aria-hidden="true" className="h-9 w-9" />
              ) : (
                <Play aria-hidden="true" className="ms-1 h-9 w-9" />
              )}
            </button>
            <div
              aria-hidden="true"
              className="flex h-32 min-w-0 flex-1 items-center justify-between gap-1"
            >
              {[42, 92, 56, 106, 66, 36, 96, 70, 50, 78, 42, 20].map((h, i) => (
                <span
                  key={i}
                  style={{ height: h }}
                  className="w-1.5 rounded-full bg-text-inverse opacity-25 sm:w-2"
                />
              ))}
            </div>
          </div>
          <div className="mt-7 text-center">
            <h2 className="text-3xl">{current.title}</h2>
            <p className="mt-2 text-sm opacity-70">
              {current.kind} · {current.length}
            </p>
            <p role="status" className="mt-3 text-xs opacity-60">
              {playing
                ? "Playing state preview · No audio is included"
                : "Silent player prototype · Choose a sample below"}
            </p>
          </div>
          <div className="mx-auto mt-7 flex max-w-2xl items-center gap-4 text-xs">
            <span>00:00</span>
            <div className="h-px flex-1 bg-text-inverse/30" />
            <span>{current.length}</span>
          </div>
        </div>
      </section>
      <section className="mx-auto grid max-w-6xl gap-8 px-6 pt-8 lg:grid-cols-[1.4fr_1fr]">
        <div>
          <Kicker>Choose your first listen</Kicker>
          <div className="mt-3 divide-y divide-border-default">
            {tracks.map((item, i) => (
              <button
                type="button"
                key={item.title}
                aria-pressed={track === i}
                onClick={() => {
                  setTrack(i);
                  setPlaying(false);
                }}
                className={`flex w-full items-center gap-4 rounded-xl px-3 py-4 text-start ${track === i ? "bg-surface-raised" : "hover:bg-surface-card"} ${focus}`}
              >
                <span className="font-serif text-2xl text-text-muted">
                  0{i + 1}
                </span>
                <span className="flex-1">
                  <span className="block font-semibold">{item.title}</span>
                  <span className="mt-1 block text-xs text-text-muted">
                    {item.kind}
                  </span>
                </span>
                <span className="text-xs text-text-muted">{item.length}</span>
                {track === i && (
                  <Headphones aria-hidden="true" className="h-4 w-4" />
                )}
              </button>
            ))}
          </div>
        </div>
        <div className="border-s border-border-default ps-6">
          <Kicker>A little help with the words</Kicker>
          <p className="mt-4 text-sm leading-relaxed text-text-secondary">
            Let the story come to you first. The transcript is here when you
            want it.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-4"
            onClick={() => setTranscript(!transcript)}
          >
            {transcript ? "Hide transcript" : "Show transcript"}
          </Button>
          {transcript && (
            <p
              dir="ltr"
              lang="en"
              className="mt-4 font-serif text-lg leading-relaxed"
            >
              {current.text}
            </p>
          )}
        </div>
      </section>
    </main>
  );
}

const scenes = [
  {
    name: "At the café",
    icon: Coffee,
    role: "Barista",
    greeting: "Hi there. What can I get for you today?",
    reply: "Could I have a small coffee, please?",
    response: "Of course. Would you like anything else?",
    hint: "Could I have …, please?",
  },
  {
    name: "At the station",
    icon: TrainFront,
    role: "Station assistant",
    greeting: "Hello! Where would you like to go?",
    reply: "I'd like a ticket to the city center, please.",
    response: "A single ticket or a return?",
    hint: "I'd like a ticket to …",
  },
  {
    name: "Meeting someone",
    icon: MessageCircle,
    role: "New classmate",
    greeting: "Hi, I'm Alex. Is this your first class?",
    reply: "Yes, it is. Nice to meet you!",
    response: "Nice to meet you too. What made you join?",
    hint: "Nice to meet you. I'm …",
  },
];
function ConversationRoom() {
  const [scene, setScene] = useState(0);
  const [sent, setSent] = useState(false);
  const [hint, setHint] = useState(false);
  const current = scenes[scene];
  const SceneIcon = current.icon;
  return (
    <main className="mx-auto max-w-7xl px-5 pb-36 pt-8 lg:px-10">
      <div className="grid overflow-hidden rounded-[2rem] border border-border-default bg-surface-card shadow-soft lg:min-h-[640px] lg:grid-cols-[240px_1fr]">
        <aside className="border-b border-border-default bg-surface-raised p-6 lg:border-b-0 lg:border-e">
          <Kicker>Choose a little scene</Kicker>
          <div className="mt-6 flex flex-wrap gap-2 lg:flex-col">
            {scenes.map((item, i) => {
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  key={item.name}
                  aria-pressed={scene === i}
                  onClick={() => {
                    setScene(i);
                    setSent(false);
                    setHint(false);
                  }}
                  className={`flex items-center gap-3 rounded-xl px-4 py-4 text-start text-sm font-semibold ${scene === i ? "bg-action-primary-bg text-text-inverse" : "hover:bg-surface-card"} ${focus}`}
                >
                  <Icon aria-hidden="true" className="h-4 w-4" />
                  {item.name}
                </button>
              );
            })}
          </div>
          <p className="mt-10 text-xs leading-relaxed text-text-muted">
            Your first conversation doesn’t have to be perfect. It just has to
            begin.
          </p>
          <p className="mt-5 text-xs text-text-muted">
            Scripted rehearsal · No microphone
          </p>
        </aside>
        <section className="flex min-w-0 flex-col">
          <div className="border-b border-border-default px-7 py-6 sm:px-10">
            <Kicker>Conversation room</Kicker>
            <h1 className="mt-2 text-4xl tracking-tight">Try saying hello.</h1>
          </div>
          <div
            aria-live="polite"
            className="flex-1 space-y-5 px-7 py-8 sm:px-10"
          >
            <div className="flex items-start gap-3">
              <span className="rounded-full bg-surface-raised p-3">
                <SceneIcon aria-hidden="true" className="h-5 w-5" />
              </span>
              <div>
                <p className="mb-2 text-xs text-text-muted">{current.role}</p>
                <p
                  dir="ltr"
                  lang="en"
                  className="max-w-lg rounded-2xl rounded-ss-none bg-surface-raised px-6 py-5 font-serif text-2xl leading-relaxed"
                >
                  {current.greeting}
                </p>
              </div>
            </div>
            {sent ? (
              <>
                <p
                  dir="ltr"
                  lang="en"
                  className="ms-auto max-w-md rounded-2xl rounded-ee-none bg-action-primary-bg/10 px-6 py-4 text-sm"
                >
                  {current.reply}
                </p>
                <div className="max-w-lg rounded-2xl bg-surface-raised px-6 py-4">
                  <p className="mb-2 text-xs text-text-muted">{current.role}</p>
                  <p dir="ltr" lang="en" className="font-serif text-xl">
                    {current.response}
                  </p>
                </div>
              </>
            ) : (
              <p className="ms-14 pt-5 text-sm text-text-muted">
                You can take your time. A simple reply is enough.
              </p>
            )}
          </div>
          <div className="border-t border-border-default bg-surface-canvas px-7 py-6 sm:px-10">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-text-muted">
              Try a sample reply
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                disabled={sent}
                onClick={() => setSent(true)}
              >
                {sent ? "First exchange complete" : current.reply}
                {!sent && <Arrow />}
              </Button>
              <Button
                type="button"
                variant="text"
                onClick={() => setHint(!hint)}
              >
                Give me a hint
              </Button>
              {sent && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setSent(false)}
                >
                  Try again
                </Button>
              )}
            </div>
            {hint && (
              <p
                role="status"
                dir="ltr"
                lang="en"
                className="mt-4 text-sm text-text-secondary"
              >
                A useful beginning: {current.hint}
              </p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

function ReadingDesk() {
  const [term, setTerm] = useState(false);
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [custom, setCustom] = useState("");
  return (
    <main className="mx-auto max-w-[1400px] px-5 pb-36 pt-7 lg:px-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <Kicker>Your reading desk</Kicker>
          <h1 className="mt-2 text-3xl tracking-tight">
            A page, and space to think.
          </h1>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => setEditing(!editing)}
        >
          <Plus aria-hidden="true" className="h-4 w-4" />
          {editing ? "Close text editor" : "Bring your own text"}
        </Button>
      </div>
      {editing && (
        <section className="mb-5 rounded-2xl border border-border-default bg-surface-card p-5">
          <label htmlFor="desk-text" className="block text-sm font-semibold">
            Paste something you want to read
          </label>
          <textarea
            id="desk-text"
            dir="ltr"
            lang="en"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            className={`mt-3 w-full rounded-xl border border-border-default bg-surface-canvas p-3 text-base ${focus}`}
          />
          <Button
            type="button"
            className="mt-3"
            disabled={!draft.trim()}
            onClick={() => {
              setCustom(draft);
              setEditing(false);
              setTerm(false);
            }}
          >
            Open on my desk
          </Button>
          <p className="mt-2 text-xs text-text-muted">
            Local preview only. Nothing is imported.
          </p>
        </section>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[150px_minmax(0,1fr)_280px]">
        <aside className="hidden py-5 lg:block">
          <Kicker>On your desk</Kicker>
          <button
            type="button"
            onClick={() => {
              setCustom("");
              setTerm(false);
            }}
            className={`mt-4 flex w-full items-center gap-2 rounded-xl bg-surface-raised px-3 py-3 text-start text-sm font-semibold ${focus}`}
          >
            <BookOpen aria-hidden="true" className="h-4 w-4" />A different way
          </button>
          <p className="mt-3 px-3 text-xs text-text-muted">Original sample</p>
          <div className="mt-10 border-t border-border-default pt-5">
            <Kicker>Kept phrases</Kicker>
            <p role="status" className="mt-3 text-sm text-text-secondary">
              {saved ? "came across" : "Keep a phrase as you read."}
            </p>
          </div>
        </aside>
        <article className="min-h-[600px] rounded-sm border border-border-default bg-surface-card px-6 py-8 shadow-soft sm:px-12 sm:py-12">
          <div className="mb-9 flex items-center justify-between gap-3 text-xs uppercase tracking-widest text-text-muted">
            <span>{custom ? "Your text" : "A short read"}</span>
            <span>{custom ? "Local preview" : "01 / 01"}</span>
          </div>
          <h2 className="text-4xl leading-tight">
            {custom ? "A page from your world" : "A different way home"}
          </h2>
          {custom ? (
            <p
              dir="ltr"
              lang="en"
              className="mt-8 whitespace-pre-wrap break-words font-serif text-xl leading-loose"
            >
              {custom}
            </p>
          ) : (
            <div
              dir="ltr"
              lang="en"
              className="mt-8 space-y-6 font-serif text-xl leading-loose"
            >
              <p>
                The city was still waking up when Lina left her apartment. She
                usually took the same route to work, but today she turned toward
                the river.
              </p>
              <p>
                A narrow path led past a row of trees. She{" "}
                <button
                  type="button"
                  aria-expanded={term}
                  onClick={() => setTerm(true)}
                  className={`rounded bg-action-primary-bg/10 px-1 text-action-primary-bg underline decoration-dotted underline-offset-4 ${focus}`}
                >
                  came across
                </button>{" "}
                a bench with a view of the water and sat down for a moment.
              </p>
              <p>
                Nothing important happened. For the first time all week, that
                felt like enough.
              </p>
            </div>
          )}
          <p className="mt-10 border-t border-border-default pt-5 text-xs text-text-muted">
            {custom
              ? "Your text stays inside this design preview."
              : "Try selecting the underlined phrase."}
          </p>
        </article>
        <aside
          aria-label="Reading companion"
          className="rounded-2xl border border-border-default bg-surface-raised p-6"
        >
          <div className="flex items-center justify-between">
            <Kicker>Beside the page</Kicker>
            <Search aria-hidden="true" className="h-4 w-4 text-text-muted" />
          </div>
          {term ? (
            <>
              <h3 className="mt-8 font-serif text-3xl">came across</h3>
              <p className="mt-3 text-sm leading-relaxed">
                Found something by chance.
              </p>
              <p className="mt-4 text-sm leading-relaxed text-text-secondary">
                Lina wasn’t looking for the bench. She discovered it on her
                walk.
              </p>
              <Button
                type="button"
                fullWidth
                variant="secondary"
                className="mt-6"
                disabled={saved}
                onClick={() => setSaved(true)}
              >
                {saved ? "Phrase kept in preview" : "Keep this phrase"}
              </Button>
            </>
          ) : (
            <>
              <span className="mt-8 inline-flex rounded-full border border-border-default p-4">
                <BookOpen
                  aria-hidden="true"
                  className="h-6 w-6 text-text-muted"
                />
              </span>
              <h3 className="mt-5 text-xl">A little help, when you need it.</h3>
              <p className="mt-3 text-sm leading-relaxed text-text-secondary">
                Select “came across” in the sample to see its meaning here.
              </p>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}

const threads = [
  {
    title: "The quiet outside",
    topic: "Nature",
    kind: "Read",
    icon: Leaf,
    word: "breathe",
    summary: "A moment by the river. A different way to see a familiar place.",
  },
  {
    title: "How cities wake up",
    topic: "Everyday life",
    kind: "Read",
    icon: Coffee,
    word: "notice",
    summary: "Small details from the streets around us.",
  },
  {
    title: "A change of plans",
    topic: "Everyday life",
    kind: "Listen",
    icon: Headphones,
    word: "listen",
    summary: "Two friends, one coffee, and a little real English.",
  },
  {
    title: "Somewhere new",
    topic: "Travel",
    kind: "Speak",
    icon: Compass,
    word: "explore",
    summary: "Rehearse a simple exchange at the station.",
  },
  {
    title: "The shape of a good question",
    topic: "Ideas",
    kind: "Read",
    icon: Lightbulb,
    word: "wonder",
    summary: "Follow a thought and see where it leads.",
  },
];
function Discovery() {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("Everything");
  const [selected, setSelected] = useState<number | null>(null);
  const visible = threads
    .map((item, index) => ({ ...item, index }))
    .filter(
      (item) =>
        (kind === "Everything" || item.kind === kind) &&
        `${item.title} ${item.topic}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
  if (selected !== null) {
    const item = threads[selected];
    if (item.kind === "Read")
      return <Reader title={item.title} onBack={() => setSelected(null)} />;
    return (
      <>
        <div className="mx-auto max-w-7xl px-6 pt-4">
          <Button
            type="button"
            variant="ghost"
            onClick={() => setSelected(null)}
          >
            <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
            Back to topics
          </Button>
        </div>
        {item.kind === "Listen" ? <Lounge /> : <ConversationRoom />}
      </>
    );
  }
  return (
    <main className="mx-auto max-w-7xl px-6 pb-36 pt-10 lg:px-12">
      <div className="mx-auto max-w-3xl text-center">
        <Kicker>Follow a thread</Kicker>
        <h1 className="mt-3 text-5xl tracking-tight sm:text-6xl">
          What pulls you in?
        </h1>
        <p className="mt-4 text-base text-text-secondary">
          Start with an interest. Find your way into English.
        </p>
        <label htmlFor="thread-search" className="sr-only">
          Search sample topics
        </label>
        <div className="mx-auto mt-6 max-w-xl">
          <Input
            id="thread-search"
            icon={Search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nature, everyday life, travel, ideas…"
            className="rounded-full py-4"
          />
        </div>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {["Everything", "Read", "Listen", "Speak"].map((item) => (
            <Button
              type="button"
              key={item}
              size="sm"
              variant={kind === item ? "primary" : "ghost"}
              aria-pressed={kind === item}
              onClick={() => setKind(item)}
            >
              {item}
            </Button>
          ))}
        </div>
      </div>
      <div className="mb-4 mt-9 flex flex-wrap justify-between gap-2">
        <Kicker>A few threads to begin with</Kicker>
        <p className="text-xs text-text-muted">
          Sample collection · Nothing added to your library
        </p>
      </div>
      <div className="grid auto-rows-[220px] gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {visible.map((item, i) => {
          const Icon = item.icon;
          return (
            <button
              type="button"
              key={item.title}
              onClick={() => setSelected(item.index)}
              className={`group relative flex flex-col justify-between overflow-hidden rounded-[1.75rem] border border-border-default p-6 text-start ${i === 0 ? "bg-action-primary-bg text-text-inverse sm:col-span-2 sm:row-span-2" : i === 3 ? "bg-surface-raised" : "bg-surface-card"} ${focus}`}
            >
              <div className="relative z-10 flex items-center justify-between text-xs uppercase tracking-wider">
                <span className="flex items-center gap-2">
                  <Icon aria-hidden="true" className="h-4 w-4" />
                  {item.topic}
                </span>
                <span>{item.kind}</span>
              </div>
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute -end-2 top-12 font-serif italic tracking-[-0.06em] opacity-10 ${i === 0 ? "text-[110px] sm:text-[150px]" : "text-7xl"}`}
              >
                {item.word}
              </span>
              <div className="relative z-10">
                <h2
                  className={`${i === 0 ? "max-w-sm text-4xl sm:text-5xl" : "text-2xl"} leading-tight`}
                >
                  {item.title}
                </h2>
                {i === 0 && (
                  <p className="mt-4 max-w-xs text-sm leading-relaxed opacity-70">
                    {item.summary}
                  </p>
                )}
                <span className="mt-4 inline-flex items-center gap-2 text-xs font-semibold">
                  {item.kind === "Read"
                    ? "Open a story"
                    : item.kind === "Listen"
                      ? "Try listening"
                      : "Enter a scene"}
                  <Arrow />
                </span>
              </div>
            </button>
          );
        })}
      </div>
      {visible.length === 0 && (
        <section className="py-12 text-center">
          <h2 className="text-2xl">No sample threads match yet.</h2>
          <Button
            type="button"
            variant="secondary"
            className="mt-4"
            onClick={() => {
              setQuery("");
              setKind("Everything");
            }}
          >
            Show all topics
          </Button>
        </section>
      )}
    </main>
  );
}

function SessionPath() {
  const [minutes, setMinutes] = useState(5);
  const [step, setStep] = useState(-1);
  const [answer, setAnswer] = useState("");
  const [showResult, setShowResult] = useState(false);
  const steps =
    minutes === 2 ? ["Read", "Notice"] : ["Read", "Notice", "Remember"];
  const complete = step === steps.length;
  return (
    <main className="mx-auto max-w-6xl px-6 pb-36 pt-10 lg:px-10">
      <div className="flex flex-wrap items-start justify-between gap-5">
        <Kicker>A few good minutes</Kicker>
        <span className="text-xs text-text-muted">
          An optional sample session · Nothing to set up
        </span>
      </div>
      <div className="mt-7 grid items-end gap-8 lg:grid-cols-[1.4fr_1fr]">
        <h1 className="text-5xl leading-[1.05] tracking-tight sm:text-6xl">
          A little time.
          <br />
          <em>Something to keep.</em>
        </h1>
        <div className="lg:pb-2">
          <label htmlFor="session-time" className="text-sm font-semibold">
            How much room do you have?
          </label>
          <div className="mt-4 flex items-center gap-3">
            <select
              id="session-time"
              value={minutes}
              onChange={(e) => {
                setMinutes(Number(e.target.value));
                setStep(-1);
                setAnswer("");
                setShowResult(false);
              }}
              className={`rounded-xl border border-border-default bg-surface-card px-5 py-3 text-sm font-semibold ${focus}`}
            >
              <option value={2}>2 minutes</option>
              <option value={5}>5 minutes</option>
              <option value={10}>10 minutes</option>
            </select>
            <span className="text-sm text-text-muted">
              {minutes === 2
                ? "One small discovery"
                : minutes === 5
                  ? "Read, notice, remember"
                  : "A little more time to reflect"}
            </span>
          </div>
        </div>
      </div>
      <ol className="my-10 flex border-y border-border-default py-6">
        {steps.map((label, i) => (
          <li
            key={label}
            aria-current={step === i ? "step" : undefined}
            className="flex flex-1 flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3"
          >
            <span
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border font-serif text-xl ${step >= i ? "border-action-primary-bg bg-action-primary-bg text-text-inverse" : "border-border-default text-text-muted"}`}
            >
              {step > i ? (
                <Check aria-hidden="true" className="h-4 w-4" />
              ) : (
                i + 1
              )}
            </span>
            <span className="text-sm font-semibold">{label}</span>
            {i < steps.length - 1 && (
              <span
                aria-hidden="true"
                className="mx-3 hidden h-px flex-1 bg-border-default sm:block"
              />
            )}
          </li>
        ))}
      </ol>
      <section className="grid gap-8 lg:grid-cols-[220px_1fr]">
        <aside className="pt-1">
          <Kicker>
            {complete
              ? "A good place to pause"
              : step < 0
                ? "Your starting point"
                : `Step ${step + 1} of ${steps.length}`}
          </Kicker>
          <p className="mt-4 text-sm leading-relaxed text-text-secondary">
            {complete
              ? "Small discoveries add up. You can stop here or explore again."
              : minutes === 10
                ? "Take your time. Read the passage aloud, and think of another place you might use the phrase."
                : "No streak to protect. No list to catch up on. Just a little English, right now."}
          </p>
        </aside>
        <div className="min-h-64 border-s-2 border-action-primary-bg ps-6 sm:ps-10">
          {step < 0 ? (
            <>
              <h2 className="text-4xl">A story. A phrase. A small win.</h2>
              <p className="mt-4 max-w-xl text-base leading-relaxed text-text-secondary">
                You’ll read a tiny scene, notice a useful expression
                {minutes > 2 ? ", and try recalling it" : ""}. That’s enough for
                a first session.
              </p>
              <Button
                type="button"
                size="lg"
                className="mt-7"
                onClick={() => setStep(0)}
              >
                Begin my sample session
                <Arrow />
              </Button>
            </>
          ) : complete ? (
            <>
              <span className="inline-flex rounded-full bg-action-primary-bg/10 p-3">
                <Check aria-hidden="true" className="h-6 w-6" />
              </span>
              <h2 className="mt-4 text-4xl">
                You have something to take with you.
              </h2>
              <p className="mt-4 font-serif text-2xl">
                came across · found by chance
              </p>
              <p role="status" className="mt-4 text-sm text-text-muted">
                Sample session complete. No activity or review schedule was
                saved.
              </p>
              <Button
                type="button"
                variant="secondary"
                className="mt-6"
                onClick={() => {
                  setStep(-1);
                  setAnswer("");
                  setShowResult(false);
                }}
              >
                Try the session again
              </Button>
            </>
          ) : step === 0 ? (
            <>
              <Kicker>A different way home</Kicker>
              <p
                dir="ltr"
                lang="en"
                className="mt-4 max-w-2xl font-serif text-3xl leading-relaxed"
              >
                Lina took a path by the river. She came across a quiet bench and
                stopped for a moment.
              </p>
              <Button type="button" className="mt-7" onClick={() => setStep(1)}>
                I’ve read it
                <Arrow />
              </Button>
            </>
          ) : step === 1 ? (
            <>
              <h2 className="text-4xl">“Came across”</h2>
              <p className="mt-4 text-base leading-relaxed text-text-secondary">
                Lina found the bench by chance. She wasn’t looking for it.
              </p>
              <p dir="ltr" lang="en" className="mt-5 font-serif text-xl">
                “I came across a lovely little café yesterday.”
              </p>
              <Button type="button" className="mt-7" onClick={() => setStep(2)}>
                {minutes === 2 ? "Keep that thought" : "Try remembering it"}
                <Arrow />
              </Button>
            </>
          ) : (
            <>
              <h2 className="text-3xl">Which phrase fits?</h2>
              <p dir="ltr" lang="en" className="mt-4 font-serif text-2xl">
                I _____ an old photograph while cleaning.
              </p>
              <div className="mt-5 flex flex-wrap gap-3">
                {["came across", "waited for"].map((value) => (
                  <Button
                    type="button"
                    key={value}
                    variant={answer === value ? "primary" : "outline"}
                    aria-pressed={answer === value}
                    onClick={() => {
                      setAnswer(value);
                      setShowResult(true);
                    }}
                  >
                    {value}
                  </Button>
                ))}
              </div>
              {showResult && (
                <p role="status" className="mt-5 text-sm">
                  {answer === "came across"
                    ? "Yes — you found it by chance."
                    : "Try again. The photograph was an unexpected discovery."}
                </p>
              )}
              <Button
                type="button"
                className="mt-5"
                disabled={answer !== "came across"}
                onClick={() => setStep(3)}
              >
                Finish this little session
                <Arrow />
              </Button>
            </>
          )}
        </div>
      </section>
    </main>
  );
}

export function NewUserHomeExplorationsPrototype({
  design = 0,
  onDesignChange,
}: {
  design?: number;
  onDesignChange?: (value: number) => void;
}) {
  const [notes, setNotes] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  const choice = designs[design] ?? designs[0];
  return (
    <div
      data-home-exploration={design}
      className="min-h-[calc(100dvh-var(--noquitlingo-titlebar-height,0px))] bg-surface-canvas text-text-primary"
    >
      <header className="border-b border-border-default bg-surface-card/80">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-4 px-6 py-4 lg:px-10">
          <AppTitlebarBrand
            ariaLabel="NoQuitLingo home"
            onClick={() => setDestination(null)}
          />
          <nav aria-label="Main navigation">
            <AppTopNavTabList
              activeTab="home"
              variant="desktop"
              onTabClick={(id) => setDestination(id === "home" ? null : id)}
            />
          </nav>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={User}
            onClick={() => setDestination("account")}
          >
            Learner
          </Button>
        </div>
        <div className="px-4 pb-3 lg:hidden">
          <AppTopNavTabList
            activeTab="home"
            variant="mobile"
            onTabClick={(id) => setDestination(id === "home" ? null : id)}
          />
        </div>
      </header>
      {destination ? (
        <main className="mx-auto max-w-3xl px-6 pb-36 pt-16">
          <Kicker>{destination}</Kicker>
          <h1 className="mt-5 text-4xl">Your space will grow with you.</h1>
          <p className="mt-5 text-base text-text-secondary">
            This screen is outside the home design preview. Your real library,
            learning activity, and account stay unchanged.
          </p>
          <Button
            type="button"
            className="mt-8"
            onClick={() => setDestination(null)}
          >
            Back to the home design
            <Arrow />
          </Button>
        </main>
      ) : design === 0 ? (
        <Edition />
      ) : design === 1 ? (
        <Lounge />
      ) : design === 2 ? (
        <ConversationRoom />
      ) : design === 3 ? (
        <ReadingDesk />
      ) : design === 4 ? (
        <Discovery />
      ) : (
        <SessionPath />
      )}
      <aside
        aria-label="Design review controls"
        className="relative border-t border-border-default bg-surface-card/95 px-4 py-3"
      >
        <div className="mx-auto max-w-7xl">
          {notes && (
            <div className="mb-4 max-h-36 max-w-3xl overflow-y-auto text-sm leading-relaxed">
              <p>{choice.pattern}</p>
              <p className="mt-2 text-text-secondary">
                Tradeoff: {choice.cost}
              </p>
              <p className="mt-2 text-xs text-text-muted">
                New user · No subscriptions, content, or history · Local sample
                interactions only
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                New directions · {design + 1} / 6
              </p>
              <p className="text-sm font-semibold">{choice.name}</p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={notes}
                onClick={() => setNotes(!notes)}
              >
                Design notes
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Previous direction"
                onClick={() => onDesignChange?.((design + 5) % 6)}
              >
                <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Next direction"
                onClick={() => onDesignChange?.((design + 1) % 6)}
              >
                <Arrow />
              </Button>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
