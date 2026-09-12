/**
 * STORYBOOK PROTOTYPE: optional first-visit setup, then an inventory-aware home.
 * No sample lesson, real import, subscription, playback, or saved onboarding state.
 */
import { useState } from "react";
import { BookOpen, Check, Headphones, Plus, Play, Upload } from "lucide-react";
import { Button, Input } from "../../components/ui";
import { ForwardArrowIcon } from "../../components/ui/DirectionalIcons";

export type HomeSituation =
  | "first-visit"
  | "first-visit-with-books"
  | "empty-returning"
  | "books"
  | "podcasts"
  | "both"
  | "learning";
const situations: { value: HomeSituation; label: string }[] = [
  { value: "first-visit", label: "First visit · Empty library" },
  {
    value: "first-visit-with-books",
    label: "First visit · Books already available",
  },
  { value: "empty-returning", label: "Setup skipped · Empty library" },
  { value: "books", label: "Books only · Nothing started" },
  { value: "podcasts", label: "Podcasts only · Nothing started" },
  { value: "both", label: "Books + podcasts · Nothing started" },
  { value: "learning", label: "Books + podcasts · Learning started" },
];
const card =
  "rounded-[2rem] border border-border-default bg-surface-card shadow-soft";
const eyebrow =
  "text-xs font-semibold uppercase tracking-[0.18em] text-text-muted";

function AdaptiveState({ situation }: { situation: HomeSituation }) {
  const [hasBooks, setHasBooks] = useState(
    ["first-visit-with-books", "books", "both", "learning"].includes(situation),
  );
  const [hasPodcasts, setHasPodcasts] = useState(
    ["podcasts", "both", "learning"].includes(situation),
  );
  const [guide, setGuide] = useState(situation.startsWith("first-visit"));
  const [activity, setActivity] = useState<"book" | "podcast" | null>(
    situation === "learning" ? "book" : null,
  );
  const [panel, setPanel] = useState<"books" | "podcasts" | null>(null);
  const [opened, setOpened] = useState<"book" | "podcast" | null>(null);
  const [fileName, setFileName] = useState("");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const ready = hasBooks || hasPodcasts;
  const bookTitle = fileName || "The Secret Garden";
  const openContent = (kind: "book" | "podcast") => {
    setGuide(false);
    setActivity(kind);
    setOpened(kind);
  };
  const addBook = () => {
    setHasBooks(true);
    setPanel(null);
    setNotice("Book available in this preview. No file was read or uploaded.");
  };
  const follow = () => {
    setHasPodcasts(true);
    setPanel(null);
    setNotice(
      "Podcast followed in this preview. Your real subscriptions are unchanged.",
    );
  };

  return (
    <div data-adaptive-state={situation}>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3 border-b border-border-default pb-4">
        <p className={eyebrow}>
          {guide ? "Make yourself at home" : "Your learning space"}
        </p>
        <div
          className="flex items-center gap-4 text-xs text-text-secondary"
          aria-label="Available content"
        >
          <span>{hasBooks ? "1 book available" : "No books yet"}</span>
          <span>
            {hasPodcasts ? "1 podcast followed" : "No podcasts followed"}
          </span>
        </div>
      </div>
      {notice && (
        <p
          role="status"
          className="mb-5 rounded-xl bg-surface-muted px-4 py-3 text-sm"
        >
          {notice}
        </p>
      )}
      {opened ? (
        <section className={`${card} p-8 sm:p-12`}>
          <p className={eyebrow}>Destination preview</p>
          <h1 className="mt-4 text-4xl">
            {opened === "book" ? bookTitle : "Everyday English"}
          </h1>
          <p className="mt-5 max-w-xl leading-relaxed text-text-secondary">
            {opened === "book"
              ? "This action would open the book in your reader."
              : "This action would open the selected episode in your podcast player."}{" "}
            The reader and player are outside this home preview. No learning
            progress or playback is recorded.
          </p>
          <Button
            type="button"
            className="mt-8"
            onClick={() => setOpened(null)}
          >
            Back to my home
          </Button>
        </section>
      ) : panel ? (
        <section
          className={`${card} p-8 sm:p-12`}
          aria-label={panel === "books" ? "Add a book" : "Find a podcast"}
        >
          <Button type="button" variant="ghost" onClick={() => setPanel(null)}>
            Back
          </Button>
          <p className={`${eyebrow} mt-8`}>
            One thing you want to spend time with
          </p>
          <h1 className="mt-4 text-4xl">
            {panel === "books"
              ? "Bring a book you love."
              : "Find a voice you enjoy."}
          </h1>
          <p className="mt-4 max-w-xl leading-relaxed text-text-secondary">
            {panel === "books"
              ? "Choose something you already want to read. Once it is available, it will appear on your home page."
              : "Follow a show to bring its episodes onto your home page. You do not need to add a book too."}
          </p>
          {panel === "books" ? (
            <div className="mt-8 max-w-xl rounded-2xl border border-dashed border-border-default p-6">
              <Upload
                aria-hidden="true"
                className="mb-4 h-7 w-7 text-text-muted"
              />
              <label
                htmlFor="setup-book-file"
                className="block text-sm font-semibold"
              >
                Choose an EPUB or PDF
              </label>
              <input
                id="setup-book-file"
                type="file"
                accept=".epub,.pdf"
                className="mt-4 block max-w-full text-sm"
                onChange={(e) => setFileName(e.target.files?.[0]?.name ?? "")}
              />
              <p className="mt-4 text-xs leading-relaxed text-text-muted">
                Prototype: filename only. No file is read or uploaded. The
                button below simulates a successful add using a fictional
                library entry.
              </p>
              <Button type="button" className="mt-5" onClick={addBook}>
                Simulate book added{" "}
                <Check aria-hidden="true" className="h-4 w-4" />
              </Button>
            </div>
          ) : (
            <div className="mt-8 max-w-xl">
              <Input
                aria-label="Search podcast previews"
                placeholder="Search by show or interest"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {"everyday english conversation".includes(
                query.toLowerCase().trim(),
              ) ? (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-5 rounded-2xl border border-border-default p-5">
                  <div>
                    <p className="font-semibold">Everyday English</p>
                    <p className="mt-1 text-sm text-text-secondary">
                      Everyday conversations · Fictional preview show
                    </p>
                  </div>
                  <Button type="button" onClick={follow}>
                    Follow in preview
                  </Button>
                </div>
              ) : (
                <div className="mt-5">
                  <p>No preview shows match.</p>
                  <Button
                    type="button"
                    variant="ghost"
                    className="mt-3"
                    onClick={() => setQuery("")}
                  >
                    Clear search
                  </Button>
                </div>
              )}
              <p className="mt-4 text-xs text-text-muted">
                One fixture for reviewing the flow. No discovery request or
                subscription is made.
              </p>
            </div>
          )}
        </section>
      ) : guide ? (
        <>
          <div className="grid items-center gap-10 py-6 lg:grid-cols-[1.05fr_1fr] lg:gap-16 lg:py-10">
            <div>
              <h1 className="text-4xl font-bold leading-tight tracking-tight sm:text-5xl">
                {ready
                  ? "You already have a place to begin."
                  : "Make room for your kind of English."}
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-text-secondary">
                {ready
                  ? "Your content is ready. Start with what you have, or add something else whenever you like."
                  : "A book you want to read. A podcast you want to hear. Bring one into your space, and we’ll take it from there."}
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Button
                  type="button"
                  onClick={() => (ready ? setGuide(false) : setPanel("books"))}
                >
                  {ready ? "Go to my home" : "Add a book"}{" "}
                  <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
                </Button>
                {!ready && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setPanel("podcasts")}
                  >
                    Find a podcast
                  </Button>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                className="mt-4"
                onClick={() => setGuide(false)}
              >
                {ready ? "Finish setup for now" : "I’ll set this up later"}
              </Button>
              <p className="mt-4 text-xs text-text-muted">
                Choose either path. No lesson, daily goal, or full checklist
                required.
              </p>
            </div>
            <section
              className={`${card} p-7 sm:p-9`}
              aria-label="Your setup guide"
            >
              <div className="flex items-center justify-between gap-3">
                <p className={eyebrow}>A little setup, then it’s yours</p>
                <span className="rounded-full bg-surface-muted px-3 py-1 text-xs">
                  Optional
                </span>
              </div>
              <h2 className="mt-6 text-2xl">
                {ready ? "Ready when you are." : "Start with one thing."}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-text-secondary">
                Books and podcasts are two ways in, not two tasks to finish.
              </p>
              <div className="mt-7 divide-y divide-border-default">
                <button
                  type="button"
                  className="flex w-full items-center gap-4 py-5 text-start focus-visible:outline focus-visible:outline-2"
                  onClick={() =>
                    hasBooks ? openContent("book") : setPanel("books")
                  }
                >
                  <BookOpen aria-hidden="true" className="h-6 w-6 shrink-0" />
                  <span className="flex-1">
                    <span className="block font-semibold">
                      {hasBooks ? "Your book is ready" : "Bring a book"}
                    </span>
                    <span className="mt-1 block text-sm text-text-secondary">
                      {hasBooks ? bookTitle : "Read something you chose."}
                    </span>
                  </span>
                  {hasBooks ? (
                    <Check aria-label="Available" className="h-5 w-5" />
                  ) : (
                    <Plus aria-hidden="true" className="h-5 w-5" />
                  )}
                </button>
                <button
                  type="button"
                  className="flex w-full items-center gap-4 py-5 text-start focus-visible:outline focus-visible:outline-2"
                  onClick={() =>
                    hasPodcasts ? openContent("podcast") : setPanel("podcasts")
                  }
                >
                  <Headphones aria-hidden="true" className="h-6 w-6 shrink-0" />
                  <span className="flex-1">
                    <span className="block font-semibold">
                      {hasPodcasts
                        ? "Your podcast is ready"
                        : "Follow a podcast"}
                    </span>
                    <span className="mt-1 block text-sm text-text-secondary">
                      {hasPodcasts
                        ? "Everyday English"
                        : "Hear more of what interests you."}
                    </span>
                  </span>
                  {hasPodcasts ? (
                    <Check aria-label="Available" className="h-5 w-5" />
                  ) : (
                    <Plus aria-hidden="true" className="h-5 w-5" />
                  )}
                </button>
              </div>
              <p className="mt-5 border-t border-border-default pt-5 text-xs leading-relaxed text-text-muted">
                Your home will organize what is available. After you begin, it
                will help you pick up where you left off.
              </p>
            </section>
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-5">
            <div>
              <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
                {activity
                  ? "Pick up your thread."
                  : ready
                    ? "Something worth coming back to."
                    : "Your space. Your first choice."}
              </h1>
              <p className="mt-4 max-w-2xl leading-relaxed text-text-secondary">
                {activity
                  ? "Your latest activity comes first. The rest of your library is close by."
                  : ready
                    ? "Start with what is already here. There’s no setup to finish."
                    : "Start with a book or a podcast whenever you’re ready."}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setGuide(true)}
            >
              Setup guide
            </Button>
          </div>
          {activity && (
            <section
              className={`${card} mt-8 flex flex-wrap items-center justify-between gap-6 p-7`}
              aria-label="Continue learning"
            >
              <div>
                <p className={eyebrow}>Continue learning</p>
                <h2 className="mt-3 text-2xl">
                  {activity === "book" ? bookTitle : "Everyday English"}
                </h2>
                <p className="mt-2 text-sm text-text-secondary">
                  {activity === "book"
                    ? "Reading · Last opened in this preview"
                    : "Listening · Last opened in this preview"}
                </p>
              </div>
              <Button type="button" onClick={() => openContent(activity)}>
                Continue {activity === "book" ? "reading" : "listening"}{" "}
                <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
              </Button>
            </section>
          )}
          {!ready ? (
            <section
              className="mt-10 grid gap-5 sm:grid-cols-2"
              aria-label="Ways to start"
            >
              <div className={`${card} p-8`}>
                <BookOpen aria-hidden="true" className="h-8 w-8" />
                <h2 className="mt-6 text-2xl">A book of your choosing.</h2>
                <p className="mt-3 text-text-secondary">
                  Bring your next read into your library.
                </p>
                <Button
                  type="button"
                  className="mt-7"
                  onClick={() => setPanel("books")}
                >
                  Add a book
                </Button>
              </div>
              <div className={`${card} p-8`}>
                <Headphones aria-hidden="true" className="h-8 w-8" />
                <h2 className="mt-6 text-2xl">A voice you’ll return to.</h2>
                <p className="mt-3 text-text-secondary">
                  Follow a podcast about something you enjoy.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  className="mt-7"
                  onClick={() => setPanel("podcasts")}
                >
                  Find a podcast
                </Button>
              </div>
            </section>
          ) : (
            <div
              className={`mt-10 grid gap-8 ${hasBooks && hasPodcasts ? "lg:grid-cols-2" : ""}`}
            >
              {hasBooks && (
                <section aria-label="Your books">
                  <div className="mb-5 flex items-center justify-between gap-3">
                    <h2 className="text-2xl">Your books</h2>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setPanel("books")}
                    >
                      Add a book <Plus aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </div>
                  <button
                    type="button"
                    onClick={() => openContent("book")}
                    className={`${card} flex w-full items-center gap-6 p-6 text-start transition-shadow hover:shadow-card focus-visible:outline focus-visible:outline-2`}
                  >
                    <div
                      aria-hidden="true"
                      className="flex h-40 w-28 shrink-0 flex-col justify-between rounded-lg bg-action-primary-bg p-4 text-text-inverse"
                    >
                      <BookOpen className="h-5 w-5" />
                      <span className="font-serif text-lg leading-tight">
                        The Secret
                        <br />
                        Garden
                      </span>
                    </div>
                    <div className="min-w-0">
                      <p className={eyebrow}>Book · Preview entry</p>
                      <h3 className="mt-3 break-words text-2xl">{bookTitle}</h3>
                      <p className="mt-2 text-sm text-text-secondary">
                        {activity === "book"
                          ? "Recently opened"
                          : "Ready to open · Not started"}
                      </p>
                      <span className="mt-5 inline-flex items-center gap-2 text-sm font-semibold">
                        {activity === "book" ? "Open book" : "Start reading"}{" "}
                        <ForwardArrowIcon
                          aria-hidden="true"
                          className="h-4 w-4"
                        />
                      </span>
                    </div>
                  </button>
                </section>
              )}
              {hasPodcasts && (
                <section aria-label="Your podcasts">
                  <div className="mb-5 flex items-center justify-between gap-3">
                    <h2 className="text-2xl">Your podcasts</h2>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setPanel("podcasts")}
                    >
                      Find podcasts{" "}
                      <Plus aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className={`${card} p-6`}>
                    <div className="flex items-center gap-4">
                      <div className="rounded-2xl bg-surface-muted p-5">
                        <Headphones aria-hidden="true" className="h-8 w-8" />
                      </div>
                      <div>
                        <p className={eyebrow}>Following · Preview show</p>
                        <h3 className="mt-2 text-xl">Everyday English</h3>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => openContent("podcast")}
                      className="mt-6 flex w-full items-center justify-between gap-4 border-t border-border-default pt-5 text-start focus-visible:outline focus-visible:outline-2"
                    >
                      <span>
                        <span className="block font-semibold">
                          Small talk, real connections
                        </span>
                        <span className="mt-1 block text-sm text-text-secondary">
                          18 min ·{" "}
                          {activity === "podcast"
                            ? "Recently opened"
                            : "Not started"}
                        </span>
                      </span>
                      <Play
                        aria-label="Open episode"
                        className="h-6 w-6 shrink-0"
                      />
                    </button>
                  </div>
                </section>
              )}
            </div>
          )}
          {ready && (!hasBooks || !hasPodcasts) && (
            <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-border-default pt-6">
              <p className="text-sm text-text-secondary">
                {hasBooks
                  ? "In the mood to listen? Podcasts can have a place here too."
                  : "Want something to read? Add a book whenever you like."}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPanel(hasBooks ? "podcasts" : "books")}
              >
                {hasBooks ? "Explore podcasts" : "Add a book"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function AdaptiveHomeContent({
  initialSituation = "first-visit",
}: {
  initialSituation?: HomeSituation;
}) {
  const [situation, setSituation] = useState<HomeSituation>(initialSituation);
  return (
    <>
      <div className="mb-7 flex flex-wrap items-center gap-3 rounded-xl border border-border-default bg-surface-muted px-4 py-3">
        <label
          htmlFor="home-situation"
          className="text-xs font-semibold text-text-secondary"
        >
          Preview user situation
        </label>
        <select
          id="home-situation"
          value={situation}
          onChange={(e) => setSituation(e.target.value as HomeSituation)}
          className="min-w-0 max-w-full rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm text-text-primary"
        >
          {situations.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-text-muted">
          Local fixtures · Changing situation resets this preview
        </p>
      </div>
      <AdaptiveState key={situation} situation={situation} />
    </>
  );
}
