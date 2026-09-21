/** Phone design companion to selected desktop concept 1. Storybook only;
 * browser-rendered, with local preview actions, not a native implementation. */
import { useRef, useState } from "react";
import { BookOpen, Headphones, Plus, Search, User } from "lucide-react";
import { AppTopNavTabList } from "../../components/layout/AppTopNav";
import { AppTitlebarBrand } from "../../components/layout/AppTitlebarChrome";
import { Button, Input } from "../../components/ui";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";
import { ReadingPreview } from "./NewUserHome.prototype";

type Destination =
  | "home"
  | "sample"
  | "podcasts"
  | "content"
  | "library"
  | "review"
  | "stats"
  | "settings"
  | "account";
const focus =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas";

export function NewUserHomeMobilePrototype() {
  const [destination, setDestination] = useState<Destination>("home");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState(false);
  const [query, setQuery] = useState("");
  const [followed, setFollowed] = useState(false);
  const scroll = useRef<HTMLElement>(null);
  const open = (next: Destination) => {
    setDestination(next);
    scroll.current?.scrollTo({ top: 0 });
  };
  const activeTab =
    destination === "library" ||
    destination === "review" ||
    destination === "stats" ||
    destination === "settings"
      ? destination
      : "home";
  const titles: Record<Destination, string> = {
    home: "Home",
    sample: "Your first read",
    podcasts: "Find a podcast",
    content: "Add your own content",
    library: "Your library",
    review: "Your saved learning",
    stats: "Your learning story",
    settings: "Settings",
    account: "Your account",
  };
  const isHome = destination === "home";
  return (
    <div
      data-mobile-home-prototype="one-small-start"
      className="mx-auto flex h-dvh min-h-[480px] w-full max-w-[430px] flex-col overflow-hidden border-x border-border-default bg-surface-canvas text-text-primary"
    >
      <header className="flex shrink-0 items-center justify-between gap-3 px-5 pb-3 pt-[max(1rem,env(safe-area-inset-top))]">
        <div className="flex min-w-0 items-center gap-3">
          {isHome ? (
            <AppTitlebarBrand
              ariaLabel="LumoraLingo home"
              onClick={() => open("home")}
            />
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Back to welcome"
              onClick={() => open("home")}
            >
              <BackArrowIcon aria-hidden="true" className="h-5 w-5" />
            </Button>
          )}
          <span className="truncate text-sm font-semibold">
            {titles[destination]}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Open your account"
          onClick={() => open("account")}
          className="min-h-11 min-w-11 rounded-full"
        >
          <User aria-hidden="true" className="h-4 w-4" />
        </Button>
      </header>
      <main
        ref={scroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 pb-8 pt-4"
      >
        {isHome ? (
          <>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">
              Welcome to LumoraLingo
            </p>
            <h1 className="mt-3 text-[32px] font-bold leading-[1.12] tracking-tight">
              Start with a little curiosity.
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-text-secondary">
              A short story. A new phrase.
              <br />
              Your first little step into English.
            </p>
            <Button
              type="button"
              fullWidth
              size="lg"
              className="mt-5 min-h-12"
              onClick={() => open("sample")}
            >
              Try a 2-minute read
              <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
            </Button>
            <p className="mt-2 text-center text-xs text-text-muted">
              No setup needed. Just a little curiosity.
            </p>
            <section
              aria-label="A preview of your first read"
              className="mt-6 overflow-hidden rounded-3xl border border-border-default bg-surface-card shadow-soft"
            >
              <div className="flex items-center justify-between gap-3 border-b border-border-default px-5 py-3">
                <span className="flex items-center gap-2 text-xs font-semibold">
                  <BookOpen aria-hidden="true" className="h-4 w-4" />A small
                  discovery
                </span>
                <span className="text-[10px] text-text-muted">
                  Sample · 2 min
                </span>
              </div>
              <blockquote
                dir="ltr"
                lang="en"
                className="px-5 pb-4 pt-5 text-start font-serif text-lg leading-relaxed"
              >
                Maya took a different street. She{" "}
                <span className="rounded bg-action-primary-bg/10 px-1 text-action-primary-bg">
                  came across
                </span>{" "}
                a small bookshop and stepped inside.
              </blockquote>
              <p className="px-5 pb-5 text-xs leading-relaxed text-text-secondary">
                <span className="font-semibold text-text-primary">
                  came across
                </span>{" "}
                · found something by chance
              </p>
            </section>
            <section aria-label="Other ways to start" className="mt-6">
              <h2 className="text-xs font-semibold text-text-muted">
                Or start with something you love
              </h2>
              <div className="mt-2 divide-y divide-border-default">
                <button
                  type="button"
                  onClick={() => open("podcasts")}
                  className={`flex min-h-16 w-full items-center gap-3 rounded-xl py-3 text-start ${focus}`}
                >
                  <span className="rounded-xl bg-surface-raised p-3">
                    <Headphones aria-hidden="true" className="h-4 w-4" />
                  </span>
                  <span className="flex-1">
                    <span className="block text-sm font-semibold">
                      Find a podcast
                    </span>
                    <span className="mt-0.5 block text-xs text-text-muted">
                      Follow a voice you enjoy.
                    </span>
                  </span>
                  <ForwardArrowIcon
                    aria-hidden="true"
                    className="h-4 w-4 text-text-muted"
                  />
                </button>
                <button
                  type="button"
                  onClick={() => open("content")}
                  className={`flex min-h-16 w-full items-center gap-3 rounded-xl py-3 text-start ${focus}`}
                >
                  <span className="rounded-xl bg-surface-raised p-3">
                    <Plus aria-hidden="true" className="h-4 w-4" />
                  </span>
                  <span className="flex-1">
                    <span className="block text-sm font-semibold">
                      Add your own content
                    </span>
                    <span className="mt-0.5 block text-xs text-text-muted">
                      Bring a little of your world.
                    </span>
                  </span>
                  <ForwardArrowIcon
                    aria-hidden="true"
                    className="h-4 w-4 text-text-muted"
                  />
                </button>
              </div>
            </section>
          </>
        ) : (
          <>
            <h1 className="mb-5 text-2xl font-bold tracking-tight">
              {titles[destination]}
            </h1>
            {destination === "sample" ? (
              <>
                <ReadingPreview interactive />
                <p className="mt-5 text-xs leading-relaxed text-text-muted">
                  Sample lesson · Preview only. Nothing is saved to your
                  account.
                </p>
              </>
            ) : destination === "podcasts" ? (
              <>
                <label
                  htmlFor="mobile-prototype-search"
                  className="mb-2 block text-sm font-semibold"
                >
                  Find a podcast or topic
                </label>
                <Input
                  id="mobile-prototype-search"
                  icon={Search}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Try everyday English"
                />
                <p className="my-4 text-xs text-text-muted">
                  Sample result for this design preview
                </p>
                {"everyday english slowly".includes(
                  query.trim().toLowerCase(),
                ) ? (
                  <article className="rounded-3xl border border-border-default bg-surface-card p-5">
                    <Headphones aria-hidden="true" className="mb-5 h-7 w-7" />
                    <h2 className="text-xl font-bold">
                      Everyday English, slowly
                    </h2>
                    <p className="mt-2 text-sm text-text-secondary">
                      Small conversations, with room to listen.
                    </p>
                    <Button
                      type="button"
                      variant="secondary"
                      className="mt-5 min-h-11"
                      aria-pressed={followed}
                      onClick={() => setFollowed(!followed)}
                    >
                      {followed ? "Following in preview" : "Follow show"}
                    </Button>
                  </article>
                ) : (
                  <div role="status">
                    <p className="text-sm">
                      No sample shows match that search.
                    </p>
                    <Button
                      type="button"
                      variant="secondary"
                      className="mt-4 min-h-11"
                      onClick={() => setQuery("")}
                    >
                      Clear search
                    </Button>
                  </div>
                )}
              </>
            ) : destination === "content" ? (
              <>
                <label
                  htmlFor="mobile-prototype-text"
                  className="block text-sm font-semibold"
                >
                  What would you like to read?
                </label>
                <p className="mb-4 mt-2 text-sm text-text-secondary">
                  Start with a short piece of English.
                </p>
                <textarea
                  id="mobile-prototype-text"
                  rows={7}
                  dir="ltr"
                  lang="en"
                  value={text}
                  onChange={(event) => {
                    setText(event.target.value);
                    setPreview(false);
                  }}
                  placeholder="Paste your text here…"
                  className={`w-full rounded-2xl border border-border-default bg-surface-card p-4 text-start text-base text-text-primary placeholder:text-text-muted ${focus}`}
                />
                <Button
                  type="button"
                  fullWidth
                  className="mt-4 min-h-12"
                  disabled={!text.trim()}
                  onClick={() => setPreview(true)}
                >
                  Preview my text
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
                <p className="mt-4 text-xs text-text-muted">
                  Local design preview. Your account stays unchanged.
                </p>
              </>
            ) : destination === "library" ? (
              <div className="space-y-3">
                <p className="mb-5 text-sm text-text-secondary">
                  Your books and podcasts will live here.
                </p>
                <Button
                  type="button"
                  fullWidth
                  className="min-h-12"
                  onClick={() => open("podcasts")}
                >
                  Find a podcast
                </Button>
                <Button
                  type="button"
                  fullWidth
                  variant="outline"
                  className="min-h-12"
                  onClick={() => open("content")}
                >
                  Add content
                </Button>
              </div>
            ) : (
              <div className="rounded-3xl border border-border-default bg-surface-card p-5">
                <p className="text-sm leading-relaxed text-text-secondary">
                  {destination === "review"
                    ? "The words and phrases you save while learning will be ready to revisit here."
                    : destination === "stats"
                      ? "Your activity will appear here after your first session."
                      : "This screen is outside the home design preview. Your account and settings stay unchanged."}
                </p>
                <Button
                  type="button"
                  className="mt-5 min-h-12"
                  onClick={() => open("home")}
                >
                  Back to welcome
                </Button>
              </div>
            )}
          </>
        )}
      </main>
      <nav
        aria-label="Main navigation"
        className="shrink-0 border-t border-border-default bg-surface-canvas px-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 [&_button]:min-h-12"
      >
        <AppTopNavTabList
          activeTab={activeTab}
          variant="mobile"
          onTabClick={(id) => open(id)}
        />
      </nav>
    </div>
  );
}
