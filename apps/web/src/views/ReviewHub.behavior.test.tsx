import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import { reviewWorkspaceResource } from "@noquitlingo/shared/local-data";
import { authService, type ReviewWorkspaceTask } from "@noquitlingo/api";
import "fake-indexeddb/auto";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../test/localDataFixture";
import { ToastProvider } from "../components/ui/Toast";
import ReviewHub from "./ReviewHub";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
}));
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  authFetch: (...args: unknown[]) => mocks.request(...args),
}));
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.queries.client,
}));
vi.mock(
  "../components/CachedImage",
  () => import("../test/uncachedImageViewMock"),
);
vi.mock("../utils/podcastClipUploadQueue", () => ({
  getActivePodcastClipUpload: () => null,
  listPendingPodcastClipUploads: vi.fn(async () => []),
  subscribePendingPodcastClipUploads: vi.fn(() => () => undefined),
  flushPendingPodcastClipUploads: vi.fn(),
}));
let local: WebLocalFixture;
const targetId = "00000000-0000-4000-8000-000000000012";
const task: ReviewWorkspaceTask = {
  key: `reading_target:${targetId}`,
  kind: "reading_target",
  learning_language: "en",
  item_id: targetId,
  cycle: 0,
  source_id: "book:1",
  unit_id: "epub:book:0",
  eligible: true,
  due_at: null,
  queue_kind: null,
};
const source = (id: string, title: string) => ({
  id,
  title,
  cover_url: null,
  index_initial: "B",
  sort_key: title,
  unit_count: 1,
  entry_count: 2,
  eligible_task_count: 1,
});
const chapter = {
  id: "epub:book:0",
  source_id: "book:1",
  source_title: "Book one",
  title: "Chapter one",
  source_type: "epub",
  unit_index: 0,
  cover_url: null,
  revision: "revision",
  entry_count: 2,
  eligible_task_count: 1,
  preview: "A curious fox jumped.",
};
const book = (unit = chapter) => ({
  ...source(unit.source_id, unit.source_title),
  units: [unit],
});
const bookPages = () =>
  Array.from({ length: 7 }, (_, index) =>
    book({
      ...chapter,
      id: `epub:book-${index}:0`,
      source_id: `book:${index + 1}`,
      source_title: `Book ${index + 1}`,
    }),
  );
function payload(path: string) {
  const url = new URL(path, "https://review.test");
  let items: unknown[] = [];
  if (url.pathname.endsWith("/sources"))
    items = [source("book:1", "Book one"), source("book:2", "Book two")];
  if (url.pathname.endsWith("/units")) items = [chapter];
  if (url.pathname.endsWith("/books")) items = [book()];
  if (url.pathname.endsWith("/entries"))
    items = [
      {
        id: "entry:1",
        task,
        kind: "word",
        text: "curious",
        context: "A curious fox jumped.",
        sentence_index: 2,
        revision: "revision",
      },
    ];
  if (url.pathname.endsWith("/tasks")) items = [task];
  return {
    items,
    total_count: items.length,
    entry_count: 2,
    eligible_task_count: 1,
    next_cursor: null,
    complete: true,
    version: "one",
    initials: { B: 2 },
  };
}
beforeEach(async () => {
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope(createCacheScope("https://review.test", "a"));
  mocks.queries = createClientReadQueryClient(mocks.cache);
  vi.spyOn(authService, "getSessionScope").mockImplementation(() =>
    mocks.cache.getScope(),
  );
  local = await createWebLocalFixture(mocks.cache);
  mocks.request
    .mockReset()
    .mockImplementation(async (path: string) => businessJson(payload(path)));
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  local.dispose();
  mocks.queries.dispose();
  mocks.cache.dispose();
  vi.restoreAllMocks();
});
function Location() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
    </output>
  );
}
function mount(query = "tab=sentence") {
  return render(
    <MemoryRouter initialEntries={[`/review?${query}`]}>
      <ToastProvider>
        <ReviewHub showTopNav={false} />
      </ToastProvider>
      <Location />
    </MemoryRouter>,
    { wrapper: local.wrapper },
  );
}

async function openBook() {
  await userEvent.click(
    await within(screen.getByRole("main", { name: "Chapters" })).findByRole(
      "button",
      { name: /^Book one/ },
    ),
  );
}

describe("Review workspace browsing", () => {
  it("maps legacy Sentence links to Reading and opens a chapter directly with its frozen search scope", async () => {
    mount("tab=sentence&query=curious");
    expect(screen.getByRole("tab", { name: "Reading" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    await openBook();
    await userEvent.click(
      await screen.findByRole("button", { name: "Chapter one" }),
    );
    const location = screen.getByTestId("location").textContent!;
    const url = new URL(location, "https://review.test");
    expect(url.pathname).toBe("/reading");
    expect(url.searchParams.get("source_id")).toBe("epub:book:0");
    expect(url.searchParams.get("review_unit")).toBe("epub:book:0");
    expect(url.searchParams.get("review_query")).toBe("curious");
    expect(url.searchParams.has("review_item_id")).toBe(false);
  });
  it("loads the source directory independently of content search and disclosure does not navigate", async () => {
    mount("query=curious");
    await screen.findByRole("button", { name: "Book two" });
    const sourceCalls = mocks.request.mock.calls.filter((call) =>
      String(call[0]).includes("/sources"),
    );
    expect(sourceCalls.length).toBeGreaterThan(0);
    expect(
      sourceCalls.every(
        (call) =>
          !new URL(call[0], "https://review.test").searchParams.has("query"),
      ),
    ).toBe(true);
    await openBook();
    await userEvent.click(
      await screen.findByRole("button", {
        name: /Chapter agenda · Chapter one/,
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: /curious A curious fox jumped/,
      }),
    ).toBeVisible();
    expect(screen.getByTestId("location").textContent).toBe(
      "/review?query=curious",
    );
  });
  it("keeps the source chooser and letter rail available with one source", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      const page = payload(path);
      if (new URL(path, "https://review.test").pathname.endsWith("/sources")) {
        page.items = [source("book:1", "Book one")];
        page.total_count = 1;
        page.initials = { B: 1 };
      }
      return businessJson(page);
    });
    mount();
    const sidebar = within(
      screen.getByRole("complementary", { name: "Choose a source" }),
    );
    expect(
      await sidebar.findByRole("button", { name: "Book one" }),
    ).toBeVisible();
    expect(
      sidebar.getByRole("button", { name: "All sources" }),
    ).toHaveAttribute("aria-pressed", "true");
    const letter = sidebar.getByRole("button", { name: "B" });
    await userEvent.click(letter);
    expect(letter).toHaveAttribute("aria-pressed", "true");
  });
  it("restores the source letter and sidebar position after a chapter visit", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://review.test");
      const result = payload(path);
      if (url.pathname.endsWith("/sources")) {
        const second = {
          ...source("book:2", "Second book"),
          index_initial: "S",
        };
        const items =
          url.searchParams.get("initial") === "S"
            ? [second]
            : [source("book:1", "Book one"), second];
        return businessJson({
          ...result,
          items,
          total_count: items.length,
          initials: { B: 1, S: 1 },
        });
      }
      return businessJson(result);
    });
    function Reader() {
      const navigate = useNavigate();
      const { search } = useLocation();
      const returnTo = new URLSearchParams(search).get("review_return")!;
      return (
        <button onClick={() => navigate(returnTo)}>Back from chapter</button>
      );
    }
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/review?query=curious"]}>
        <Routes>
          <Route path="/review" element={<ReviewHub showTopNav={false} />} />
          <Route path="/reading" element={<Reader />} />
        </Routes>
      </MemoryRouter>,
      { wrapper: local.wrapper },
    );
    const sidebar = () =>
      within(screen.getByRole("complementary", { name: "Choose a source" }));
    await sidebar().findByRole("button", { name: "Book one" });
    await user.click(sidebar().getByRole("button", { name: "S" }));
    await waitFor(() =>
      expect(
        sidebar().queryByRole("button", { name: "Book one" }),
      ).not.toBeInTheDocument(),
    );
    const book = await sidebar().findByRole("button", { name: "Second book" });
    book.closest<HTMLElement>(".overflow-y-auto")!.scrollTop = 57;
    await openBook();
    await user.click(
      await screen.findByRole("button", { name: "Chapter one" }),
    );
    await user.click(screen.getByRole("button", { name: "Back from chapter" }));

    expect(sidebar().getByRole("button", { name: "S" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const restored = await sidebar().findByRole("button", {
      name: "Second book",
    });
    expect(
      sidebar().queryByRole("button", { name: "Book one" }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(restored.closest<HTMLElement>(".overflow-y-auto")!.scrollTop).toBe(
        57,
      ),
    );
  });
  it.each(["fresh visit", "Chapters", "Choose a source"])(
    "does not restore a saved anchor over %s",
    async (pane) => {
      const returning = pane !== "fresh visit";
      const next = Promise.withResolvers<Response>();
      const first = payload("/api/review-workspace/books");
      const books = bookPages();
      const continuation = vi.fn(() => next.promise);
      mocks.request.mockImplementation(async (path: string) => {
        const url = new URL(path, "https://review.test");
        if (!url.pathname.endsWith("/books"))
          return businessJson(payload(path));
        return url.searchParams.has("cursor")
          ? continuation()
          : businessJson({
              ...first,
              items: books.slice(0, 6),
              total_count: 7,
              complete: false,
              next_cursor: "more",
            });
      });
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          observe() {}
          disconnect() {}
        },
      );
      sessionStorage.setItem(
        `review:browse:${mocks.cache.getScope()}:/review?category=reading`,
        JSON.stringify({
          scroll: 167,
          sidebar: 86,
          expanded: [],
          anchor: { id: "book:7", offset: -12 },
        }),
      );
      try {
        mount(returning ? "category=reading&restore=1" : "category=reading");
        const main = screen.getByRole("main", { name: "Chapters" });
        const sidebar = (
          await screen.findByRole("button", { name: "Book two" })
        ).closest<HTMLElement>(".overflow-y-auto")!;
        if (!returning) {
          expect(
            await within(main).findByRole("button", {
              name: "Load more",
            }),
          ).toBeEnabled();
          expect(continuation).not.toHaveBeenCalled();
          expect(main.scrollTop).toBe(0);
          return;
        }
        await waitFor(() => expect(continuation).toHaveBeenCalledOnce());
        fireEvent.wheel(pane === "Chapters" ? main : sidebar, { deltaY: 90 });
        main.scrollTop = 24;
        sidebar.scrollTop = 31;
        next.resolve(
          businessJson({ ...first, items: books.slice(6), total_count: 7 }),
        );
        expect(
          await within(main).findByRole("button", { name: /^Book 7/ }),
        ).toBeVisible();
        expect(main.scrollTop).toBe(24);
        expect(sidebar.scrollTop).toBe(31);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
  it("anchors an explicit density change to the current chapter", async () => {
    mount("category=reading");
    await openBook();
    const chapter = await screen.findByRole("button", { name: "Chapter one" });
    const row = chapter.closest<HTMLElement>("[data-review-unit]")!;
    const compact = screen.getByRole("button", { name: "Compact" });
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () =>
        new DOMRect(
          0,
          compact.getAttribute("aria-pressed") === "true" ? 90 : 50,
          100,
          100,
        ),
    );
    const main = screen.getByRole("main", { name: "Chapters" });
    main.scrollTop = 21;
    fireEvent.scroll(main);
    await userEvent.click(compact);
    expect(compact).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(main.scrollTop).toBe(61));
  });
  it("keeps the old chapter and its entries visible but inert until a new query is admitted", async () => {
    const next = Promise.withResolvers<Response>();
    const taskRead = Promise.withResolvers<Response>();
    const firstPage = payload("/api/review-workspace/books");
    const request = (view: string, query?: string) =>
      mocks.request.mock.calls.some(([path]) => {
        const url = new URL(path, "https://review.test");
        return (
          url.pathname.endsWith(`/${view}`) &&
          url.searchParams.get("query") === (query ?? null)
        );
      });
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://review.test");
      if (url.pathname.endsWith("/tasks")) return taskRead.promise;
      if (url.pathname.endsWith("/books") && url.searchParams.has("query"))
        return next.promise;
      return businessJson(payload(path));
    });
    const user = userEvent.setup();
    mount("tab=reading");
    await openBook();
    await user.click(
      await screen.findByRole("button", {
        name: /Chapter agenda · Chapter one/,
      }),
    );
    const review = screen.getByRole("button", {
      name: "Review this selection",
    });
    const oldEntry = await screen.findByRole("button", {
      name: /curious A curious fox jumped/,
    });
    await user.click(review);
    await waitFor(() => expect(request("tasks")).toBe(true));

    await user.click(
      screen.getByRole("button", { name: "Search review items" }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "Search review items" }),
      "harbor",
    );
    await waitFor(() => expect(request("books", "harbor")).toBe(true));
    const oldChapter = screen.getByRole("button", { name: "Chapter one" });
    expect(oldChapter).toBeVisible();
    expect(oldChapter).toBeDisabled();
    expect(oldEntry).toBeVisible();
    expect(oldEntry).toBeDisabled();
    expect(review).toBeDisabled();

    await act(async () => {
      taskRead.resolve(businessJson(payload("/api/review-workspace/tasks")));
    });
    expect(screen.getByTestId("location").textContent).toMatch(/^\/review\?/);
    next.resolve(
      businessJson({
        ...firstPage,
        items: [
          book({
            ...chapter,
            id: "epub:book:1",
            title: "The harbor",
            unit_index: 1,
          }),
        ],
      }),
    );
    const result = await screen.findByRole("button", { name: "The harbor" });
    expect(oldChapter).not.toBeInTheDocument();
    expect(review).toBeEnabled();
    await user.click(result);
    const location = new URL(
      screen.getByTestId("location").textContent!,
      "https://review.test",
    );
    expect(location.pathname).toBe("/reading");
    expect(location.searchParams.get("review_query")).toBe("harbor");
    expect(location.searchParams.get("review_unit")).toBe("epub:book:1");
  });
  it("keeps the content continuation disabled and busy until the next page is shown", async () => {
    const next = Promise.withResolvers<Response>();
    const firstPage = payload("/api/review-workspace/books");
    const books = bookPages();
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://review.test");
      if (!url.pathname.endsWith("/books")) return businessJson(payload(path));
      if (url.searchParams.has("cursor")) return next.promise;
      return Response.json({
        ...firstPage,
        items: books.slice(0, 6),
        total_count: 7,
        complete: false,
        next_cursor: "more",
      });
    });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    try {
      mount();
      const chapters = within(screen.getByRole("main", { name: "Chapters" }));
      const more = await chapters.findByRole("button", { name: "Load more" });
      await userEvent.click(more);
      await waitFor(() => expect(more).toBeDisabled());
      expect(more).toHaveAttribute("aria-busy", "true");
      expect(chapters.getByRole("button", { name: /^Book 1/ })).toBeVisible();

      next.resolve(
        Response.json({ ...firstPage, items: books.slice(6), total_count: 7 }),
      );
      expect(
        await chapters.findByRole("button", { name: /^Book 7/ }),
      ).toBeVisible();
      expect(more).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps a confirmed empty Podcast view through a failed background refresh", async () => {
    const empty = {
      ...payload("/api/review-workspace/units"),
      items: [],
      total_count: 0,
      entry_count: 0,
      eligible_task_count: 0,
    };
    let failed = false;
    mocks.request.mockImplementation(async (path: string) => {
      if (new URL(path, "https://review.test").pathname.endsWith("/units")) {
        if (failed) throw new Error("unavailable");
        return businessJson(empty);
      }
      return businessJson(payload(path));
    });
    mount("tab=podcast");
    const episodes = within(screen.getByRole("main", { name: "Episodes" }));
    expect(
      await episodes.findByRole("heading", { name: "No reviews yet" }),
    ).toBeVisible();
    expect(episodes.getByRole("link", { name: "Listen" })).toHaveAttribute(
      "href",
      "/podcast",
    );
    failed = true;
    const scope = reviewWorkspaceResource(
      undefined,
      "units",
      { category: "podcast" },
      6,
    );
    await act(async () => {
      await expect(local.runtime.synchronize(scope, true)).rejects.toThrow();
    });
    expect(
      episodes.getByRole("heading", { name: "No reviews yet" }),
    ).toBeVisible();
    expect(episodes.queryByRole("alert")).not.toBeInTheDocument();
    const notices = within(
      screen.getByRole("region", { name: "Notifications" }),
    );
    expect(await notices.findByRole("status")).toHaveTextContent(
      "We couldn't load your reviews.",
    );
  });

  it("offers to clear the selection only for a confirmed filtered empty result", async () => {
    const pending = Promise.withResolvers<Response>();
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://review.test");
      return url.pathname.endsWith("/books") && url.searchParams.has("query")
        ? pending.promise
        : businessJson(payload(path));
    });
    mount("category=reading&source=book%3A2&query=unknown");
    const chapters = within(screen.getByRole("main", { name: "Chapters" }));
    expect(
      chapters.queryByRole("button", { name: "Clear filters" }),
    ).not.toBeInTheDocument();
    pending.resolve(
      businessJson({
        ...payload("/api/review-workspace/books"),
        items: [],
        total_count: 0,
        entry_count: 0,
        eligible_task_count: 0,
      }),
    );
    await userEvent.click(
      await chapters.findByRole("button", { name: "Clear filters" }),
    );
    expect(
      await chapters.findByRole("button", { name: /^Book one/ }),
    ).toBeVisible();
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/review?category=reading",
    );
    expect(screen.getByTestId("location")).not.toHaveTextContent(
      /source=|query=/,
    );
  });

  it("shows acquisition errors with retry rather than an empty completed workspace", async () => {
    mocks.request.mockRejectedValue(new Error("offline"));
    mount();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText("No matching items")).toBeNull();
    mocks.request.mockImplementation(async (path: string) =>
      businessJson(payload(path)),
    );
    await userEvent.click(
      within(screen.getByRole("alert")).getByRole("button", {
        name: "Try again",
      }),
    );
    expect(
      await within(screen.getByRole("main", { name: "Chapters" })).findByRole(
        "button",
        { name: /^Book one/ },
      ),
    ).toBeVisible();
  });
});
