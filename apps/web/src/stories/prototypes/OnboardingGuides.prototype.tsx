/**
 * STORYBOOK ONLY: three Shopify-inspired onboarding compositions.
 * Two real setup milestones: content available, then content opened.
 * Add/follow/open are in-memory simulations; no lessons or learning progress.
 */
import { useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Headphones,
  Library,
  Plus,
  User,
  X,
} from "lucide-react";
import { AppTopNavTabList } from "../../components/layout/AppTopNav";
import { AppTitlebarBrand } from "../../components/layout/AppTitlebarChrome";
import { Button } from "../../components/ui";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";

const names = [
  "Inline setup guide",
  "Setup companion",
  "Focused steps",
] as const;
const descriptions = [
  "Closest to Shopify: a collapsible checklist above the library, with one task expanded.",
  "A narrow guide beside the library. The workspace stays visible while setup progresses.",
  "One step at a time inside Home, with a small step rail and an always-available exit.",
];
type Inventory = "empty" | "books" | "podcasts" | "both";
const panel = "rounded-xl border border-border-default bg-surface-card";
const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas";

function StepMark({ done, number }: { done: boolean; number: number }) {
  return (
    <span
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${done ? "border-action-primary-bg bg-action-primary-bg text-text-inverse" : "border-border-default text-text-muted"}`}
    >
      {done ? <Check aria-label="Complete" className="h-3.5 w-3.5" /> : number}
    </span>
  );
}

function Progress({ count }: { count: number }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <p className="whitespace-nowrap text-xs text-text-secondary">
        {count} of 2 steps complete
      </p>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={2}
        aria-valuenow={count}
        className="flex h-1.5 w-24 shrink-0 gap-1 overflow-hidden rounded-full bg-border-default"
      >
        {[1, 2].map((i) => (
          <span
            key={i}
            className={`h-full flex-1 ${count >= i ? "bg-action-primary-bg" : ""}`}
          />
        ))}
      </div>
    </div>
  );
}

function AddChoices({
  add,
  vertical = false,
}: {
  add: (kind: "book" | "podcast") => void;
  vertical?: boolean;
}) {
  return (
    <div
      className={`mt-5 flex gap-3 ${vertical ? "flex-col items-stretch" : "flex-wrap"}`}
    >
      <Button type="button" size="sm" onClick={() => add("book")}>
        <BookOpen aria-hidden="true" className="h-4 w-4" />
        Add a book
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => add("podcast")}
      >
        <Headphones aria-hidden="true" className="h-4 w-4" />
        Find a podcast
      </Button>
    </div>
  );
}

function SetupTask({
  ready,
  open,
  add,
  hasBooks,
  compact = false,
}: {
  ready: boolean;
  open: () => void;
  add: (kind: "book" | "podcast") => void;
  hasBooks: boolean;
  compact?: boolean;
}) {
  return (
    <div>
      <p className="text-sm leading-relaxed text-text-secondary">
        {ready
          ? "Your content is available. Open it to finish getting set up."
          : "Add a book you want to read, or follow a podcast you want to hear. Either one is enough."}
      </p>
      {ready ? (
        <Button type="button" size="sm" className="mt-5" onClick={open}>
          {hasBooks ? "Open your book" : "Open your podcast"}
          <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
        </Button>
      ) : (
        <AddChoices add={add} vertical={compact} />
      )}
    </div>
  );
}

function LibraryContent({
  books,
  podcasts,
  guideVisible,
  add,
  open,
}: {
  books: boolean;
  podcasts: boolean;
  guideVisible: boolean;
  add: (kind: "book" | "podcast") => void;
  open: () => void;
}) {
  const [tab, setTab] = useState("All");
  const ready = books || podcasts;
  return (
    <section aria-label="Library" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border-default pb-4">
        <h2 className="font-sans text-lg font-semibold">Your library</h2>
        <div className="flex gap-1" aria-label="Library filters">
          {["All", "Books", "Podcasts"].map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={tab === value}
              onClick={() => setTab(value)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${tab === value ? "bg-surface-muted text-text-primary" : "text-text-muted"} ${focus}`}
            >
              {value}
            </button>
          ))}
        </div>
      </div>
      {!ready ? (
        <div className="flex min-h-52 flex-col items-center justify-center px-4 py-8 text-center">
          <Library aria-hidden="true" className="h-8 w-8 text-text-muted" />
          <h3 className="mt-4 font-sans text-base font-medium">
            Your books and podcasts will appear here
          </h3>
          <p className="mt-2 max-w-md text-sm text-text-muted">
            {guideVisible
              ? "Use the setup guide to add your first item."
              : "Add something you’d like to read or listen to."}
          </p>
          {!guideVisible && <AddChoices add={add} />}
        </div>
      ) : (
        <div className="py-5">
          <div className="flex flex-wrap gap-5">
            {books && tab !== "Podcasts" && (
              <button
                type="button"
                aria-label="Open The Secret Garden"
                onClick={open}
                className={`w-36 text-start ${focus}`}
              >
                <div className="flex h-44 flex-col justify-between rounded-lg bg-action-primary-bg p-4 text-text-inverse">
                  <BookOpen aria-hidden="true" className="h-5 w-5" />
                  <span className="font-serif text-xl leading-tight">
                    The Secret Garden
                  </span>
                  <span className="text-[10px]">FRANCES H. BURNETT</span>
                </div>
                <h3 className="mt-3 font-sans text-sm font-semibold">
                  The Secret Garden
                </h3>
                <p className="mt-1 text-xs text-text-muted">
                  Book · Preview item
                </p>
              </button>
            )}
            {podcasts && tab !== "Books" && (
              <button
                type="button"
                aria-label="Open Everyday English"
                onClick={open}
                className={`w-36 text-start ${focus}`}
              >
                <div className="flex h-36 flex-col justify-between rounded-lg border border-border-default bg-surface-muted p-4">
                  <Headphones aria-hidden="true" className="h-7 w-7" />
                  <span className="font-sans text-lg font-semibold">
                    Everyday
                    <br />
                    English
                  </span>
                </div>
                <h3 className="mt-3 font-sans text-sm font-semibold">
                  Everyday English
                </h3>
                <p className="mt-1 text-xs text-text-muted">
                  Podcast · Preview show
                </p>
              </button>
            )}
          </div>
          {((tab === "Books" && !books) ||
            (tab === "Podcasts" && !podcasts)) && (
            <div className="py-6">
              <p className="text-sm text-text-secondary">
                {tab === "Books"
                  ? "No books added yet."
                  : "No podcasts followed yet."}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-4"
                onClick={() => add(tab === "Books" ? "book" : "podcast")}
              >
                {tab === "Books" ? "Add a book" : "Find a podcast"}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function GuideFrame({
  children,
  title,
  count,
  hide,
  collapsed,
  collapse,
}: {
  children: ReactNode;
  title: string;
  count: number;
  hide: () => void;
  collapsed?: boolean;
  collapse?: () => void;
}) {
  return (
    <section aria-label="Setup guide" className={panel}>
      <div className="flex items-start justify-between gap-4 p-5">
        <div>
          <h2 className="font-sans text-base font-semibold">{title}</h2>
          <Progress count={count} />
        </div>
        <div className="flex gap-1">
          {collapse && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={
                collapsed ? "Expand setup guide" : "Collapse setup guide"
              }
              aria-expanded={!collapsed}
              onClick={collapse}
            >
              {collapsed ? (
                <ChevronDown aria-hidden="true" className="h-4 w-4" />
              ) : (
                <ChevronUp aria-hidden="true" className="h-4 w-4" />
              )}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Dismiss setup guide"
            onClick={hide}
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </Button>
        </div>
      </div>
      {!collapsed && children}
    </section>
  );
}

export function OnboardingGuidesPrototype({
  design = 0,
  initialInventory = "empty",
  onDesignChange,
}: {
  design?: number;
  initialInventory?: Inventory;
  onDesignChange?: (value: number) => void;
}) {
  const [books, setBooks] = useState(
    initialInventory === "books" || initialInventory === "both",
  );
  const [podcasts, setPodcasts] = useState(
    initialInventory === "podcasts" || initialInventory === "both",
  );
  const [visible, setVisible] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [opened, setOpened] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const [notice, setNotice] = useState("");
  const [notes, setNotes] = useState(false);
  const [adding, setAdding] = useState(false);
  const ready = books || podcasts;
  const count = (ready ? 1 : 0) + (opened ? 1 : 0);
  const hide = () => {
    setVisible(false);
    setNotice("Setup guide dismissed. You can reopen it from Home.");
  };
  const add = (kind: "book" | "podcast") => {
    setAdding(false);
    if (kind === "book") setBooks(true);
    else setPodcasts(true);
    setNotice(
      kind === "book"
        ? "Preview: a book was added. No file was uploaded."
        : "Preview: a podcast was followed. No real subscription changed.",
    );
    setCollapsed(false);
  };
  const open = () => {
    setOpened(true);
    setHandoff(true);
    setNotice(
      "Preview: your content would open in the reader or podcast player. No playback or learning progress is recorded.",
    );
  };
  const library = (
    <LibraryContent
      books={books}
      podcasts={podcasts}
      guideVisible={visible}
      add={add}
      open={open}
    />
  );
  const task = (
    <SetupTask ready={ready} open={open} add={add} hasBooks={books} />
  );
  const completion = (
    <div className="border-t border-border-default px-5 pb-5 pt-4">
      <p className="text-sm text-text-secondary">
        You’re set up. Keep adding content whenever you like.
      </p>
      <Button type="button" size="sm" className="mt-4" onClick={hide}>
        Done
      </Button>
    </div>
  );
  return (
    <div
      data-onboarding-design={design}
      className="flex min-h-[calc(100dvh-var(--noquitlingo-titlebar-height,0px))] flex-col bg-surface-canvas text-text-primary"
    >
      <header className="border-b border-border-default bg-surface-card">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-4 lg:px-8">
          <AppTitlebarBrand
            ariaLabel="NoQuitLingo home"
            onClick={() => setHandoff(false)}
          />
          <nav aria-label="Main navigation">
            <AppTopNavTabList
              activeTab="home"
              variant="desktop"
              onTabClick={(id) => {
                setHandoff(false);
                if (id !== "home")
                  setNotice(
                    "This preview focuses on Home. Other pages are unchanged.",
                  );
              }}
            />
          </nav>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={User}
            onClick={() =>
              setNotice("Your account is unchanged in this design preview.")
            }
          >
            Learner
          </Button>
        </div>
        <div className="px-4 pb-3 lg:hidden">
          <AppTopNavTabList
            activeTab="home"
            variant="mobile"
            onTabClick={() => setNotice("This preview focuses on Home.")}
          />
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8 lg:px-8">
        <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-sans text-2xl font-semibold tracking-tight">
              Home
            </h1>
            <p className="mt-1 text-sm text-text-secondary">
              Your books, podcasts, and learning in one place.
            </p>
          </div>
          <div className="flex gap-2">
            {!visible && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setVisible(true);
                  setCollapsed(false);
                }}
              >
                Setup guide
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setAdding(true);
                setHandoff(false);
              }}
            >
              <Plus aria-hidden="true" className="h-4 w-4" />
              Add content
            </Button>
          </div>
        </div>
        {notice && (
          <p
            role="status"
            className="mb-5 rounded-lg bg-surface-muted px-4 py-3 text-xs leading-relaxed text-text-secondary"
          >
            {notice}
          </p>
        )}
        {adding && (
          <section aria-label="Add content" className={`${panel} mb-7 p-5`}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-sans text-base font-semibold">
                Add to your library
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAdding(false)}
              >
                Cancel
              </Button>
            </div>
            <p className="mt-2 text-sm text-text-secondary">
              Choose a book or a podcast. This preview adds a demo item without
              uploading or subscribing.
            </p>
            <AddChoices add={add} />
          </section>
        )}
        {handoff ? (
          <section className={`${panel} mb-7 p-6`} aria-label="Content handoff">
            <div className="flex items-center gap-3">
              <Check aria-hidden="true" className="h-5 w-5" />
              <h2 className="font-sans text-lg font-semibold">
                Setup complete
              </h2>
            </div>
            <p className="mt-3 text-sm text-text-secondary">
              In the app, your selected content opens here. This preview stops
              at the handoff.
            </p>
            <Button
              type="button"
              className="mt-5"
              size="sm"
              onClick={() => setHandoff(false)}
            >
              Back to Home
            </Button>
          </section>
        ) : null}
        {design === 0 ? (
          <div className="space-y-8">
            {visible && (
              <GuideFrame
                title="Setup guide"
                count={count}
                hide={hide}
                collapsed={collapsed}
                collapse={() => setCollapsed(!collapsed)}
              >
                {opened ? (
                  completion
                ) : (
                  <div className="border-t border-border-default p-2">
                    <div
                      className={`rounded-lg p-4 ${!ready ? "bg-surface-muted/70" : ""}`}
                    >
                      <div className="flex items-center gap-3">
                        <StepMark done={ready} number={1} />
                        <h3 className="font-sans text-sm font-semibold">
                          Add your first content
                        </h3>
                        {ready && (
                          <span className="ms-auto text-xs text-text-muted">
                            Complete
                          </span>
                        )}
                      </div>
                      {!ready && <div className="ms-9 mt-3">{task}</div>}
                    </div>
                    <div
                      className={`mt-1 rounded-lg p-4 ${ready ? "bg-surface-muted/70" : ""}`}
                    >
                      <div className="flex items-center gap-3">
                        <StepMark done={false} number={2} />
                        <h3
                          className={`font-sans text-sm font-semibold ${ready ? "" : "text-text-muted"}`}
                        >
                          Open it from your library
                        </h3>
                      </div>
                      {ready ? (
                        <div className="ms-9 mt-3">{task}</div>
                      ) : (
                        <p className="ms-9 mt-2 text-xs text-text-muted">
                          Available after adding a book or following a podcast.
                        </p>
                      )}
                    </div>
                    <div className="px-4 pb-2 pt-4">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={hide}
                      >
                        I’ll do this later
                      </Button>
                    </div>
                  </div>
                )}
              </GuideFrame>
            )}
            {ready ? (
              library
            ) : !visible && !adding ? (
              <section
                aria-label="Get started"
                className="border-t border-border-default py-6"
              >
                <h2 className="font-sans text-base font-semibold">
                  Add your first content
                </h2>
                <p className="mt-2 text-sm text-text-secondary">
                  Choose a book or a podcast whenever you’re ready.
                </p>
                <AddChoices add={add} />
              </section>
            ) : null}
          </div>
        ) : design === 1 ? (
          <div
            className={`grid gap-8 ${visible ? "lg:grid-cols-[minmax(0,1fr)_320px]" : ""}`}
          >
            <div>{library}</div>
            {visible && (
              <aside aria-label="Setup companion">
                <GuideFrame title="Get started" count={count} hide={hide}>
                  {opened ? (
                    completion
                  ) : (
                    <div className="border-t border-border-default p-5">
                      <ol className="space-y-4">
                        <li className="flex items-center gap-3">
                          <StepMark done={ready} number={1} />
                          <span className="text-sm font-medium">
                            Add content
                          </span>
                        </li>
                        <li className="flex items-center gap-3">
                          <StepMark done={false} number={2} />
                          <span
                            className={`text-sm font-medium ${!ready ? "text-text-muted" : ""}`}
                          >
                            Open from your library
                          </span>
                        </li>
                      </ol>
                      <div className="mt-6 border-t border-border-default pt-5">
                        <h3 className="mb-3 font-sans text-sm font-semibold">
                          {ready
                            ? "Next: open your content"
                            : "Choose your first item"}
                        </h3>
                        <SetupTask
                          ready={ready}
                          open={open}
                          add={add}
                          hasBooks={books}
                          compact
                        />
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="mt-5"
                        onClick={hide}
                      >
                        I’ll do this later
                      </Button>
                    </div>
                  )}
                </GuideFrame>
              </aside>
            )}
          </div>
        ) : (
          <div className="space-y-8">
            {visible && (
              <section
                aria-label="Setup guide"
                className={`${panel} overflow-hidden`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-default px-6 py-4">
                  <div>
                    <h2 className="font-sans text-base font-semibold">
                      Set up your library
                    </h2>
                    <p className="mt-1 text-xs text-text-muted">
                      Two short steps. Finish whenever you’re ready.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={hide}
                  >
                    I’ll do this later
                  </Button>
                </div>
                <div className="grid md:grid-cols-[220px_minmax(0,1fr)]">
                  <div className="border-b border-border-default bg-surface-muted/40 p-6 md:border-b-0 md:border-e">
                    <ol className="space-y-6">
                      <li className="flex items-center gap-3">
                        <StepMark done={ready} number={1} />
                        <span className="text-sm font-medium">Add content</span>
                      </li>
                      <li className="flex items-center gap-3">
                        <StepMark done={opened} number={2} />
                        <span
                          className={`text-sm font-medium ${!ready ? "text-text-muted" : ""}`}
                        >
                          Open your library
                        </span>
                      </li>
                    </ol>
                    <div className="mt-8">
                      <Progress count={count} />
                    </div>
                  </div>
                  <div className="px-6 py-8 sm:px-9">
                    <p className="text-xs font-medium text-text-muted">
                      {opened
                        ? "ALL SET"
                        : ready
                          ? "STEP 2 OF 2"
                          : "STEP 1 OF 2"}
                    </p>
                    <h3 className="mt-3 font-sans text-xl font-semibold">
                      {opened
                        ? "Your library is ready."
                        : ready
                          ? "Open your first item."
                          : "What would you like to start with?"}
                    </h3>
                    {opened ? (
                      <>
                        <p className="mt-3 text-sm text-text-secondary">
                          You can return to Home and keep building your library.
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          className="mt-5"
                          onClick={hide}
                        >
                          Done
                        </Button>
                      </>
                    ) : (
                      <div className="mt-4 max-w-lg">{task}</div>
                    )}
                  </div>
                </div>
              </section>
            )}
            {library}
          </div>
        )}
      </main>
      <footer
        aria-label="Design review controls"
        className="border-t border-border-default bg-surface-card px-5 py-4"
      >
        <div className="mx-auto max-w-6xl">
          {notes && (
            <p className="mb-4 max-w-3xl text-sm text-text-secondary">
              {descriptions[design]} Shopify-inspired guidance, composed with
              NoQuitLingo controls. Add/follow/open simulate two setup
              milestones; no files, subscriptions, or learning records change.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold">
                {design + 1} / 3 · {names[design]}
              </p>
              <p className="mt-1 text-xs text-text-muted">
                Design preview · All content and actions are simulated
              </p>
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
                aria-label="Previous onboarding variation"
                onClick={() => onDesignChange?.((design + 2) % 3)}
              >
                <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="Next onboarding variation"
                onClick={() => onDesignChange?.((design + 1) % 3)}
              >
                <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
