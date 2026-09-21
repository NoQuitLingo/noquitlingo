/**
 * DESIGN PROTOTYPE: seven first-use Home directions, mounted only by Storybook.
 * Empty account: no history, subscriptions, or library items. All actions are
 * in-memory previews. Samples are original content for this design exercise.
 * English copy is provisional; localize the selected design before shipping.
 */
import { useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  FileText,
  Headphones,
  Library,
  ListChecks,
  Plus,
  Search,
  Upload,
  User,
  type LucideIcon,
} from "lucide-react";
import { AppTopNavTabList } from "../../components/layout/AppTopNav";
import { AppTitlebarBrand } from "../../components/layout/AppTitlebarChrome";
import { Button, Input } from "../../components/ui";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";
import { CoverCard, withTone } from "../../views/navDashboard/coverCard";
import {
  AdaptiveHomeContent,
  type HomeSituation,
} from "./AdaptiveHome.prototype";

const homeDirections = [
  {
    name: "One small start",
    premise:
      "Optional first-visit setup, then a home organized around available books, podcast subscriptions, and actual activity.",
    tradeoff:
      "Production needs resolved inventory and a separate persisted setup-dismissal state. One content type is enough; never require both.",
  },
  {
    name: "Choose your way",
    premise:
      "Start with the learner’s intent, then reveal one relevant next step.",
    tradeoff:
      "Adds a choice before starting; avoids asking learners to understand source types.",
  },
  {
    name: "Your first session",
    premise: "A short, optional learning path teaches the core loop by doing.",
    tradeoff: "More guidance and more steps; the path must remain optional.",
  },
  {
    name: "The starter shelf",
    premise:
      "An editorial shelf makes learning possibilities tangible immediately.",
    tradeoff:
      "Needs maintained starter content; examples must never look like existing user data.",
  },
  {
    name: "Follow your curiosity",
    premise: "An embedded podcast search turns the empty page into discovery.",
    tradeoff:
      "Fast for listeners; depends on network discovery and privileges podcasts.",
  },
  {
    name: "Bring something you love",
    premise:
      "A content workbench helps learners start with their own text or files.",
    tradeoff:
      "Best for motivated importers; other users need an obvious sample escape route.",
  },
  {
    name: "A quiet welcome",
    premise:
      "A compact welcome preserves the library structure with two clear entry points.",
    tradeoff:
      "Lowest integration cost, but offers less immediate learning value.",
  },
] as const;

type Props = {
  variant: number;
  onVariantChange?: (variant: number) => void;
  homeContent?: ReactNode;
  reviewContent?: ReactNode;
  initialHomeSituation?: HomeSituation;
};
type Action =
  | "sample"
  | "discover"
  | "import"
  | "library"
  | "review"
  | "stats"
  | "settings"
  | "account"
  | "audio-visual";
const panel =
  "rounded-[2rem] border border-border-default bg-surface-card shadow-soft";
const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas";
const sampleText =
  "On her way home, Maya took a different street. She came across a small bookshop and stepped inside. Sometimes, a small change can lead to an unexpected discovery.";

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
      {children}
    </p>
  );
}
function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-8 max-w-2xl">
      <Eyebrow>Welcome to LumoraLingo</Eyebrow>
      <h1 className="mt-3 text-3xl font-bold leading-tight tracking-tight text-text-primary sm:text-4xl">
        {title}
      </h1>
      <p className="mt-4 max-w-xl text-base leading-relaxed text-text-secondary">
        {children}
      </p>
    </div>
  );
}
function StartButton({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Button type="button" size="lg" onClick={onClick}>
      {children}
      <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
    </Button>
  );
}
function SmallRoute({
  icon: Icon,
  title,
  detail,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  detail: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-4 rounded-2xl p-4 text-start transition-colors hover:bg-surface-raised ${focus}`}
    >
      <span className="rounded-xl border border-border-default bg-surface-canvas p-3">
        <Icon aria-hidden="true" className="h-5 w-5 text-text-secondary" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-text-primary">{title}</span>
        <span className="mt-1 block text-sm text-text-secondary">{detail}</span>
      </span>
      <ForwardArrowIcon
        aria-hidden="true"
        className="h-4 w-4 shrink-0 text-text-muted"
      />
    </button>
  );
}
export function ReadingPreview({
  interactive = false,
  onSave,
}: {
  interactive?: boolean;
  onSave?: () => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <div className={`${panel} overflow-hidden`}>
      <div className="flex items-center justify-between gap-3 border-b border-border-default px-6 py-4">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <BookOpen aria-hidden="true" className="h-4 w-4" />A small discovery
        </span>
        <span className="text-xs text-text-muted">Sample · 2 min</span>
      </div>
      <div className="p-6 sm:p-8">
        <div
          dir="ltr"
          lang="en"
          className="text-start font-serif text-xl leading-loose text-text-primary"
        >
          On her way home, Maya took a different street. She{" "}
          {interactive ? (
            <button
              type="button"
              onClick={() => setRevealed(!revealed)}
              aria-expanded={revealed}
              className={`rounded-md bg-action-primary-bg/10 px-1 text-action-primary-bg underline decoration-dotted underline-offset-4 ${focus}`}
            >
              came across
            </button>
          ) : (
            <span className="rounded-md bg-action-primary-bg/10 px-1 text-action-primary-bg">
              came across
            </span>
          )}{" "}
          a small bookshop and stepped inside.
        </div>
        {interactive ? (
          <p className="mt-5 text-sm text-text-muted">
            Select “came across” to explore the phrase.
          </p>
        ) : (
          <div className="mt-6 rounded-2xl bg-surface-raised p-4">
            <p className="text-sm font-semibold">came across</p>
            <p className="mt-1 text-sm text-text-secondary">
              Found something by chance.
            </p>
          </div>
        )}
        {revealed && (
          <div className="mt-5 rounded-2xl bg-surface-raised p-5">
            <p className="font-semibold">came across</p>
            <p className="mt-1 text-sm text-text-secondary">
              Found something by chance.
            </p>
            <Button
              type="button"
              variant="secondary"
              className="mt-4"
              disabled={saved}
              onClick={() => {
                setSaved(true);
                onSave?.();
              }}
            >
              {saved ? "Phrase saved in preview" : "Save phrase"}
            </Button>
          </div>
        )}
        <p role="status" className="mt-4 text-xs text-text-muted">
          {saved
            ? "Your first phrase is ready to revisit. This preview does not save to your account."
            : "Read something interesting. Make a little of it yours."}
        </p>
      </div>
    </div>
  );
}
const goals = [
  {
    icon: BookOpen,
    title: "Understand what I read",
    detail: "Stories, articles, and the words inside them.",
    next: "Start with a short story",
    body: "Explore a phrase in context, then save it for another day.",
    action: "sample" as const,
  },
  {
    icon: Headphones,
    title: "Understand what I hear",
    detail: "Real voices and topics worth listening to.",
    next: "Find your first podcast",
    body: "Choose a topic you enjoy. Follow a show when you find a good fit.",
    action: "discover" as const,
  },
  {
    icon: FileText,
    title: "Learn from my own content",
    detail: "Make the English in your life easier to follow.",
    next: "Bring a piece of your world",
    body: "Paste a short text or explore the file import options.",
    action: "import" as const,
  },
];
function ChooseYourWay({ open }: { open: (action: Action) => void }) {
  const [selected, setSelected] = useState(0);
  const goal = goals[selected];
  return (
    <>
      <Heading title="What would you like to feel more confident doing?">
        Start with what matters to you. You can explore everything else whenever
        you like.
      </Heading>
      <div className="grid gap-4 md:grid-cols-3">
        {goals.map(({ icon: Icon, title, detail }, index) => (
          <button
            type="button"
            key={title}
            aria-pressed={selected === index}
            onClick={() => setSelected(index)}
            className={`${panel} p-7 text-start transition ${focus} ${selected === index ? "border-action-primary-bg ring-1 ring-action-primary-bg" : "hover:bg-surface-raised"}`}
          >
            <div className="mb-10 flex items-center justify-between">
              <Icon
                aria-hidden="true"
                className="h-8 w-8 text-action-primary-bg"
              />
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full border ${selected === index ? "border-action-primary-bg bg-action-primary-bg text-text-inverse" : "border-border-default"}`}
              >
                {selected === index && (
                  <Check aria-hidden="true" className="h-4 w-4" />
                )}
              </span>
            </div>
            <h2 className="text-xl font-bold">{title}</h2>
            <p className="mt-3 text-sm leading-relaxed text-text-secondary">
              {detail}
            </p>
          </button>
        ))}
      </div>
      <section
        aria-live="polite"
        className="mt-8 flex flex-col justify-between gap-6 rounded-3xl bg-surface-raised p-7 sm:flex-row sm:items-center"
      >
        <div>
          <Eyebrow>A good first step</Eyebrow>
          <h2 className="mt-2 text-xl font-bold">{goal.next}</h2>
          <p className="mt-2 text-sm text-text-secondary">{goal.body}</p>
        </div>
        <StartButton onClick={() => open(goal.action)}>
          {selected === 0
            ? "Try a short read"
            : selected === 1
              ? "Explore podcasts"
              : "Add content"}
        </StartButton>
      </section>
      <p className="mt-5 text-sm text-text-muted">
        This is a starting point, not a learning plan you have to stick to.
      </p>
    </>
  );
}
function FirstSession({ open }: { open: (action: Action) => void }) {
  const [step, setStep] = useState(0);
  return (
    <>
      <Heading title="Make your first little breakthrough.">
        A short read. One new phrase. A reason to come back.
      </Heading>
      <div className="grid gap-8 lg:grid-cols-[280px_1fr]">
        <aside className="py-4">
          <Eyebrow>Your first session</Eyebrow>
          <ol className="mt-6 space-y-7">
            {[
              "Read a small story",
              "Explore a phrase",
              "Keep it for later",
            ].map((label, index) => (
              <li
                key={label}
                aria-current={step === index ? "step" : undefined}
                className="flex items-center gap-4"
              >
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-sm font-semibold ${step >= index ? "border-action-primary-bg bg-action-primary-bg text-text-inverse" : "border-border-default text-text-muted"}`}
                >
                  {step > index ? (
                    <Check aria-hidden="true" className="h-4 w-4" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span
                  className={
                    step === index
                      ? "font-semibold text-text-primary"
                      : "text-text-secondary"
                  }
                >
                  {label}
                </span>
              </li>
            ))}
          </ol>
          <Button
            type="button"
            variant="text"
            className="mt-10"
            onClick={() => open("discover")}
          >
            I’d rather explore on my own
          </Button>
        </aside>
        <div>
          {step === 0 ? (
            <section className={`${panel} p-8 sm:p-10`}>
              <Eyebrow>01 / Read · About 2 minutes</Eyebrow>
              <h2 className="mt-4 font-serif text-3xl">A small discovery</h2>
              <p
                dir="ltr"
                lang="en"
                className="my-8 text-start font-serif text-xl leading-loose"
              >
                {sampleText}
              </p>
              <StartButton onClick={() => setStep(1)}>
                Explore a phrase
              </StartButton>
            </section>
          ) : (
            <>
              <ReadingPreview interactive onSave={() => setStep(2)} />
              {step === 2 && (
                <div
                  role="status"
                  className="mt-5 rounded-2xl bg-action-primary-bg/10 p-5"
                >
                  <h2 className="font-bold">
                    That’s your first learning loop.
                  </h2>
                  <p className="mt-2 text-sm text-text-secondary">
                    Read, notice, revisit. Keep going with something that
                    interests you.
                  </p>
                  <Button
                    type="button"
                    className="mt-4"
                    onClick={() => open("discover")}
                  >
                    Find something to learn from
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

const samples = [
  {
    title: "A small discovery",
    subtitle: "Everyday life · 2 min read",
    coverGlyph: "Aa",
    sourceType: "epub",
    coverTone: withTone(0),
  },
  {
    title: "A better kind of break",
    subtitle: "Wellbeing · 3 min read",
    coverGlyph: "Bb",
    sourceType: "epub",
    coverTone: withTone(2),
  },
  {
    title: "The long way home",
    subtitle: "Travel · 3 min read",
    coverGlyph: "Cc",
    sourceType: "epub",
    coverTone: withTone(4),
  },
];
function StarterShelf({
  open,
  pickSample,
}: {
  open: (action: Action) => void;
  pickSample: (index: number) => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <Heading title="Find your next ‘just one more page.’">
          A few small reads to help you find your feet. Preview one before
          adding anything to your library.
        </Heading>
        <Button
          type="button"
          variant="outline"
          className="mb-8"
          icon={Plus}
          onClick={() => open("import")}
        >
          Add your own
        </Button>
      </div>
      <section className={`${panel} p-6 sm:p-8`}>
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold">
            A little shelf to get you started
          </h2>
          <span className="text-xs text-text-muted">
            Sample collection · Not in your library
          </span>
        </div>
        <div className="grid gap-8 sm:grid-cols-3">
          {samples.map((sample, index) => (
            <button
              type="button"
              key={sample.title}
              onClick={() => pickSample(index)}
              className={`group rounded-xl text-start ${focus}`}
            >
              <CoverCard item={sample} forceAspectClass="aspect-[4/3]" />
              <h3 className="mt-4 text-lg font-bold">{sample.title}</h3>
              <p className="mt-1 text-sm text-text-secondary">
                {sample.subtitle}
              </p>
              <span className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-action-primary-bg">
                Preview read
                <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
              </span>
            </button>
          ))}
        </div>
      </section>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <SmallRoute
          icon={Headphones}
          title="More of a listener?"
          detail="Find a podcast about something you love."
          onClick={() => open("discover")}
        />
        <SmallRoute
          icon={Library}
          title="Your library grows with you"
          detail="See where your own content will live."
          onClick={() => open("library")}
        />
      </div>
    </>
  );
}
const shows = [
  {
    title: "Everyday English, slowly",
    topic: "Everyday life",
    description: "Small conversations, with room to listen.",
    glyph: "Ee",
  },
  {
    title: "A curious world",
    topic: "Science",
    description: "Big ideas, in approachable English.",
    glyph: "Cw",
  },
  {
    title: "Somewhere new",
    topic: "Travel",
    description: "Stories about places and the people in them.",
    glyph: "Sn",
  },
];
function PodcastDiscovery() {
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("All topics");
  const [followed, setFollowed] = useState<string[]>([]);
  const filtered = shows.filter(
    (show) =>
      (topic === "All topics" || show.topic === topic) &&
      `${show.title} ${show.topic}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <section>
      <label
        htmlFor="home-prototype-search"
        className="mb-2 block text-sm font-semibold"
      >
        Find a podcast or a topic
      </label>
      <Input
        id="home-prototype-search"
        icon={Search}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Try travel, science, everyday life…"
      />
      <div className="my-5 flex flex-wrap gap-2">
        {["All topics", "Everyday life", "Science", "Travel"].map((item) => (
          <Button
            type="button"
            key={item}
            size="sm"
            variant={topic === item ? "primary" : "outline"}
            aria-pressed={topic === item}
            onClick={() => setTopic(item)}
          >
            {item}
          </Button>
        ))}
      </div>
      <p className="mb-4 text-xs text-text-muted">
        Sample search results for this design preview
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        {filtered.map((show, index) => (
          <article key={show.title} className={`${panel} p-5`}>
            <div className="mb-5">
              <CoverCard
                item={{
                  title: show.title,
                  subtitle: show.topic,
                  coverGlyph: show.glyph,
                  coverTone: withTone(index),
                  sourceType: "podcast",
                }}
                forceAspectClass="aspect-[2/1]"
              />
            </div>
            <h2 className="text-lg font-bold">{show.title}</h2>
            <p className="mt-2 text-sm text-text-secondary">
              {show.description}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-5"
              aria-pressed={followed.includes(show.title)}
              onClick={() =>
                setFollowed((current) =>
                  current.includes(show.title)
                    ? current.filter((title) => title !== show.title)
                    : [...current, show.title],
                )
              }
            >
              {followed.includes(show.title)
                ? "Following in preview"
                : "Follow show"}
            </Button>
          </article>
        ))}
      </div>
      {filtered.length === 0 && (
        <div className={`${panel} p-8`}>
          <h2 className="font-bold">No sample shows match that search.</h2>
          <p className="mt-2 text-sm text-text-secondary">
            Try another topic, or clear the filters to see the sample
            collection.
          </p>
          <Button
            type="button"
            variant="secondary"
            className="mt-4"
            onClick={() => {
              setQuery("");
              setTopic("All topics");
            }}
          >
            Clear search and filters
          </Button>
        </div>
      )}
      <p role="status" className="mt-5 text-sm text-text-muted">
        {followed.length
          ? `${followed.length} ${followed.length === 1 ? "show followed" : "shows followed"} in this preview. Nothing has been added to your account.`
          : "Preview a few possibilities. Follow only what interests you."}
      </p>
    </section>
  );
}
function FollowCuriosity({ open }: { open: (action: Action) => void }) {
  return (
    <>
      <Heading title="Good English starts with a good story.">
        Find a voice you want to come back to. What are you curious about?
      </Heading>
      <PodcastDiscovery />
      <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-border-default pt-6">
        <p className="text-sm text-text-secondary">
          Prefer reading at your own pace?
        </p>
        <Button type="button" variant="text" onClick={() => open("sample")}>
          Try a short read
          <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
    </>
  );
}
function ContentWorkbench({
  open,
  nested = false,
}: {
  open: (action: Action) => void;
  nested?: boolean;
}) {
  const [tab, setTab] = useState("Paste text");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState(false);
  const [fileName, setFileName] = useState("");
  return (
    <div className="grid items-start gap-10 lg:grid-cols-[0.8fr_1.2fr]">
      <div className="pt-6">
        {nested ? (
          <h2 className="mb-6 text-3xl font-bold">
            Your interests. Your English.
          </h2>
        ) : (
          <Heading title="Your interests. Your English.">
            A page from a book. An article you saved. Something you’ve been
            meaning to understand.
          </Heading>
        )}
        <p className="max-w-sm text-sm leading-relaxed text-text-secondary">
          Bring a little of your world into LumoraLingo and give yourself
          something worth learning from.
        </p>
        <div className="mt-10 rounded-2xl bg-surface-raised p-5">
          <p className="text-sm font-semibold">Nothing in mind yet?</p>
          <Button
            type="button"
            variant="text"
            className="mt-2"
            onClick={() => open("sample")}
          >
            Try our 2-minute sample
          </Button>
        </div>
      </div>
      <section className={`${panel} p-6 sm:p-8`}>
        <div
          className="mb-7 flex flex-wrap gap-2"
          aria-label="Content input method"
        >
          {["Paste text", "Choose a file"].map((item) => (
            <Button
              type="button"
              key={item}
              variant={tab === item ? "primary" : "ghost"}
              aria-pressed={tab === item}
              onClick={() => {
                setTab(item);
                setPreview(false);
              }}
            >
              {item}
            </Button>
          ))}
        </div>
        {tab === "Paste text" ? (
          <>
            <label
              htmlFor="home-prototype-text"
              className="block font-semibold"
            >
              What would you like to read?
            </label>
            <p className="mb-3 mt-2 text-sm text-text-secondary">
              A short piece of English is a great place to start.
            </p>
            <textarea
              id="home-prototype-text"
              dir="ltr"
              lang="en"
              rows={8}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setPreview(false);
              }}
              placeholder="Paste your text here…"
              className={`w-full resize-y rounded-2xl border border-border-default bg-surface-canvas p-4 text-start text-base leading-relaxed text-text-primary placeholder:text-text-muted ${focus}`}
            />
            <Button
              type="button"
              className="mt-5"
              disabled={!text.trim()}
              onClick={() => setPreview(true)}
            >
              Preview my text
              <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
            </Button>
            {preview && (
              <div
                role="status"
                className="mt-5 rounded-2xl bg-surface-raised p-5"
              >
                <h2 className="font-bold">Your reading preview</h2>
                <p
                  dir="ltr"
                  lang="en"
                  className="mt-3 whitespace-pre-wrap break-words text-start font-serif leading-relaxed"
                >
                  {text}
                </p>
              </div>
            )}
          </>
        ) : (
          <div className="rounded-2xl border border-dashed border-border-default bg-surface-canvas p-7">
            <Upload
              aria-hidden="true"
              className="mb-5 h-8 w-8 text-action-primary-bg"
            />
            <h2 className="text-xl font-bold">Start with a book or document</h2>
            <p className="mt-2 text-sm text-text-secondary">EPUB or PDF</p>
            <label
              htmlFor="home-prototype-file"
              className="mt-6 block text-sm font-semibold"
            >
              Choose a file to preview its selection
            </label>
            <input
              id="home-prototype-file"
              type="file"
              accept=".epub,.pdf"
              onChange={(event) =>
                setFileName(event.target.files?.[0]?.name ?? "")
              }
              className={`mt-3 block w-full min-w-0 text-sm file:me-3 file:rounded-lg file:border-0 file:bg-surface-raised file:px-4 file:py-3 file:text-text-primary ${focus}`}
            />
            <p
              role="status"
              className="mt-4 break-words text-sm text-text-secondary"
            >
              {fileName
                ? `Selected: ${fileName}. No file contents are read or uploaded in this preview.`
                : "Your chosen file will appear here."}
            </p>
          </div>
        )}
        <p className="mt-5 text-xs leading-relaxed text-text-muted">
          Design preview only. Text and file selections stay in this page and
          reset when you switch designs.
        </p>
      </section>
    </div>
  );
}
function QuietWelcome({ open }: { open: (action: Action) => void }) {
  return (
    <>
      <div className="mb-8 flex items-center justify-between">
        <div>
          <Eyebrow>Your space to learn</Eyebrow>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">
            Welcome to your library.
          </h1>
        </div>
        <Library aria-hidden="true" className="h-7 w-7 text-text-muted" />
      </div>
      <section
        className={`${panel} grid overflow-hidden md:grid-cols-[1.3fr_0.7fr]`}
      >
        <div className="p-8 sm:p-12">
          <span className="mb-7 inline-flex rounded-2xl bg-action-primary-bg/10 p-4">
            <BookOpen
              aria-hidden="true"
              className="h-7 w-7 text-action-primary-bg"
            />
          </span>
          <h2 className="text-3xl font-bold tracking-tight">
            Make room for your next discovery.
          </h2>
          <p className="mb-7 mt-4 max-w-lg leading-relaxed text-text-secondary">
            You haven’t added anything yet. Find a podcast or bring your own
            content, and this space will become your learning home.
          </p>
          <div className="flex flex-wrap gap-3">
            <StartButton onClick={() => open("discover")}>
              Find a podcast
            </StartButton>
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={() => open("import")}
            >
              Add content
            </Button>
          </div>
        </div>
        <div className="flex flex-col justify-center border-t border-border-default bg-surface-raised p-8 sm:p-10 md:border-s md:border-t-0">
          <Eyebrow>Once you get started</Eyebrow>
          <div className="mt-7 space-y-7">
            {[
              {
                icon: BookOpen,
                title: "Pick up your story",
                text: "Continue from where you stop.",
              },
              {
                icon: ListChecks,
                title: "Keep the useful words",
                text: "Revisit what you want to remember.",
              },
            ].map(({ icon: Icon, title, text }) => (
              <div key={title}>
                <Icon
                  aria-hidden="true"
                  className="mb-3 h-5 w-5 text-text-secondary"
                />
                <h3 className="font-semibold">{title}</h3>
                <p className="mt-1 text-sm text-text-secondary">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
      <div className="mt-8 flex flex-wrap items-center justify-between gap-4 px-2">
        <p className="text-sm text-text-muted">
          One interesting thing is enough to begin.
        </p>
        <Button type="button" variant="text" onClick={() => open("library")}>
          Explore the library sections
          <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
    </>
  );
}

function SampleDestination({ index }: { index: number }) {
  if (index === 0) return <ReadingPreview interactive />;
  return (
    <section className={`${panel} p-8`}>
      <Eyebrow>Sample · 3 min read</Eyebrow>
      <h2 className="mt-4 font-serif text-3xl">{samples[index].title}</h2>
      <p
        dir="ltr"
        lang="en"
        className="mt-6 text-start font-serif text-xl leading-loose"
      >
        {index === 1
          ? "At lunchtime, Leo left his phone on his desk and went outside. He noticed the sound of the trees for the first time that week. A break did not have to be long to make a difference."
          : "The bus was late, so Nina decided to walk. The journey took longer, but she found a quiet park along the way. By the time she arrived, she was glad she had taken the long way home."}
      </p>
      <p className="mt-6 text-sm text-text-muted">
        An original sample for this design preview. Nothing is added to your
        library.
      </p>
    </section>
  );
}

export function NewUserHomePrototype({
  variant,
  onVariantChange,
  homeContent,
  reviewContent,
  initialHomeSituation = "first-visit",
}: Props) {
  const [destination, setDestination] = useState<Action | null>(null);
  const [sampleIndex, setSampleIndex] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const direction = homeDirections[variant - 1] ?? homeDirections[0];
  const open = (action: Action) => {
    setSampleIndex(0);
    setDestination(action);
  };
  const activeTab =
    destination === "review"
      ? "review"
      : destination === "stats"
        ? "stats"
        : destination === "settings"
          ? "settings"
          : destination === "library"
            ? "library"
            : "home";
  const destinationTitles: Record<Action, string> = {
    sample: "Your first short read",
    discover: "Find your first podcast",
    import: "Add your first piece of content",
    library: "A place for every kind of story",
    review: "Keep the English you discover",
    stats: "Your learning story starts here",
    settings: "Make LumoraLingo feel like yours",
    account: "Welcome, Learner",
    "audio-visual": "Audiobooks and visual reading",
  };
  return (
    <div
      data-home-prototype={variant}
      className="min-h-[calc(100dvh-var(--lumoralingo-titlebar-height,0px))] bg-surface-canvas text-text-primary"
    >
      <header className="border-b border-border-default bg-surface-card/80">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-5 lg:px-10">
          <AppTitlebarBrand
            ariaLabel="LumoraLingo home"
            onClick={() => setDestination(null)}
          />
          <nav aria-label="Main navigation">
            <AppTopNavTabList
              activeTab={activeTab}
              variant="desktop"
              onTabClick={(id) =>
                id === "home"
                  ? setDestination(null)
                  : open(id === "library" ? "library" : id)
              }
            />
          </nav>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={User}
            onClick={() => open("account")}
          >
            Learner
          </Button>
        </div>
        <div className="px-4 pb-3 lg:hidden">
          <AppTopNavTabList
            activeTab={activeTab}
            variant="mobile"
            onTabClick={(id) =>
              id === "home"
                ? setDestination(null)
                : open(id === "library" ? "library" : id)
            }
          />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 pb-40 pt-10 lg:px-10 lg:pt-12">
        {destination ? (
          <>
            <Button
              type="button"
              variant="ghost"
              className="mb-7"
              onClick={() => setDestination(null)}
            >
              <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
              Back to welcome
            </Button>
            <h1 className="mb-7 text-3xl font-bold tracking-tight">
              {destinationTitles[destination]}
            </h1>
            {destination === "sample" ? (
              <div className="max-w-2xl">
                <SampleDestination index={sampleIndex} />
              </div>
            ) : destination === "discover" ? (
              <PodcastDiscovery />
            ) : destination === "import" ? (
              <ContentWorkbench open={open} nested />
            ) : destination === "library" ? (
              <div className={`${panel} divide-y divide-border-default p-3`}>
                <SmallRoute
                  icon={BookOpen}
                  title="Reading"
                  detail="Add a book or paste some text."
                  onClick={() => open("import")}
                />
                <SmallRoute
                  icon={Headphones}
                  title="Podcasts"
                  detail="Find a show to follow."
                  onClick={() => open("discover")}
                />
                <SmallRoute
                  icon={Library}
                  title="Audiobooks and visual reading"
                  detail="Explore more ways to learn."
                  onClick={() => open("audio-visual")}
                />
              </div>
            ) : (
              <div className={`${panel} max-w-2xl p-8`}>
                <p className="leading-relaxed text-text-secondary">
                  {destination === "review"
                    ? "When you save words and phrases while learning, you’ll be able to revisit them here."
                    : destination === "stats"
                      ? "Your activity will appear here after your first session."
                      : "This destination is outside the home-page design preview. Your real library, settings, and account stay unchanged."}
                </p>
                <Button
                  type="button"
                  className="mt-6"
                  onClick={() => setDestination(null)}
                >
                  Return to welcome
                </Button>
              </div>
            )}
          </>
        ) : homeContent ? (
          homeContent
        ) : variant === 1 ? (
          <AdaptiveHomeContent initialSituation={initialHomeSituation} />
        ) : variant === 2 ? (
          <ChooseYourWay open={open} />
        ) : variant === 3 ? (
          <FirstSession open={open} />
        ) : variant === 4 ? (
          <StarterShelf
            open={open}
            pickSample={(index) => {
              setSampleIndex(index);
              setDestination("sample");
            }}
          />
        ) : variant === 5 ? (
          <FollowCuriosity open={open} />
        ) : variant === 6 ? (
          <ContentWorkbench open={open} />
        ) : (
          <QuietWelcome open={open} />
        )}
      </main>
      <aside
        aria-label="Design review controls"
        className={
          variant === 1 && !homeContent
            ? "relative border-t border-border-default bg-surface-card/95 px-4 py-3"
            : "fixed inset-x-0 bottom-0 z-50 border-t border-border-default bg-surface-card/95 px-4 py-3 shadow-card backdrop-blur-xl"
        }
      >
        {reviewContent ?? (
          <div className="mx-auto max-w-6xl">
            {showNotes && (
              <div className="mb-4 max-h-40 max-w-3xl overflow-y-auto text-sm leading-relaxed">
                <p>{direction.premise}</p>
                <p className="mt-1 text-text-secondary">
                  Tradeoff: {direction.tradeoff}
                </p>
                <p className="mt-2 text-xs text-text-muted">
                  {variant === 1
                    ? "Use Preview user situation to inspect first visits, skipped setup, available content, and learning activity. All changes are local fixtures."
                    : "Starting fixture: signed in · 0 subscriptions · 0 added items · 0 sessions. Actions are local previews; switching designs resets them."}
                </p>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Design preview · {variant} of 7
                </p>
                <p className="text-sm font-semibold">{direction.name}</p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-expanded={showNotes}
                  onClick={() => setShowNotes(!showNotes)}
                >
                  Design notes
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label="Previous design"
                  onClick={() =>
                    onVariantChange?.(variant === 1 ? 7 : variant - 1)
                  }
                >
                  <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label="Next design"
                  onClick={() =>
                    onVariantChange?.(variant === 7 ? 1 : variant + 1)
                  }
                >
                  <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
