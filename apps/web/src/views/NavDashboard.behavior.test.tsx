import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notifyContentUploadBatchCompleted } from "@lumoralingo/api";

import NavDashboard from "./NavDashboard";
vi.mock(
  "../components/CachedImage",
  () => import("../test/uncachedImageViewMock"),
);
import {
  CLIENT_CACHE_LIMITS,
  CacheReadError,
  projectNavigationSummary,
  type NavigationSummary,
} from "@lumoralingo/shared/client-cache";
import type { NavigationReadOptions } from "../api/navDashboard";
import type { ContinueApiItem } from "./navDashboard/types";

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

const emptySourceSummary = () => ({
  schema_version: "1.0",
  collections: {
    reading: { count: 0, previews: [] },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});

const sourceSummaryWithReadingPreviews = () => ({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 2,
      previews: [
        {
          id: "epub:901:book-one",
          source_type: "epub",
          item_id: "book-one",
          title: "Book One",
          subtitle: "Local EPUB Library",
        },
        {
          id: "epub:902:book-two",
          source_type: "epub",
          item_id: "book-two",
          title: "Book Two",
          subtitle: "Local EPUB Library",
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});

const sourceSummaryWithCountsButNoPreviews = () => ({
  schema_version: "1.0",
  collections: {
    reading: { count: 1, previews: [] },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});

const sourceSummaryWithAudiobook = () => ({
  schema_version: "1.0",
  collections: {
    reading: { count: 0, previews: [] },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 1, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});

const readingShelfItem = (
  itemId: string,
  title: string,
  overrides: Record<string, unknown> = {},
) => ({
  item_db_id: Array.from(itemId).reduce(
    (total, character) => total + character.charCodeAt(0),
    0,
  ),
  item_id: itemId,
  title,
  item_type: "book",
  mode_capabilities: { reading: "native", sentence_study: "derivable" },
  source_format: "epub",
  index_status: "indexed",
  ...overrides,
});

const localReadingLibrary = (
  items: ReturnType<typeof readingShelfItem>[] = [],
) => ({
  schema_version: "1.0",
  sources: [
    {
      source_db_id: 1,
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Local Reading Library",
      items,
      item_count: items.length,
      items_limit: 36,
      items_offset: 0,
      has_more_items: false,
    },
  ],
});

const navMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  subscribeToPodcast: vi.fn(),
  subscribeContentProgressChanged: vi.fn(),
  getDownloads: vi.fn(),
  getEpubCatalog: vi.fn(),
  getComicCatalog: vi.fn(),
  getContinueItems: vi.fn(),
  getPracticeToday: vi.fn(),
  getSourceSummary: vi.fn(),
  getLocalSourceLibrary: vi.fn(),
  getPodcastFeeds: vi.fn(),
  getEpubUnitsWithStatus: vi.fn(),
  preloadPodcastRoute: vi.fn(),
}));

const desktopRuntimeMocks = vi.hoisted(() => ({
  runtime: null as {
    isDesktop: boolean;
    desktopRuntimeMode: "unset" | "cloud" | "local-only" | "self-hosted";
  } | null,
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => navMocks.navigate,
  };
});

vi.mock("../context/DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: () => desktopRuntimeMocks.runtime,
}));

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    sourcesApi: {
      ...actual.sourcesApi,
      getLocalSourceLibrary: navMocks.getLocalSourceLibrary,
    },
  };
});

vi.mock("@lumoralingo/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/shared")>();
  return {
    ...actual,
    pickStablePreviewSources: <T,>(items: T[], count: number) =>
      items.slice(0, count),
    subscribeContentProgressChanged: navMocks.subscribeContentProgressChanged,
  };
});

vi.mock("../api/navDashboard", () => ({
  getDownloads: navMocks.getDownloads,
  getEpubCatalog: navMocks.getEpubCatalog,
  getComicCatalog: navMocks.getComicCatalog,
  getContinueItems: navMocks.getContinueItems,
  getPracticeToday: navMocks.getPracticeToday,
  getSourceSummary: navMocks.getSourceSummary,
  getPodcastFeeds: navMocks.getPodcastFeeds,
  getEpubUnitsWithStatus: navMocks.getEpubUnitsWithStatus,
}));

vi.mock("../api/podcast", () => ({
  subscribeToPodcast: navMocks.subscribeToPodcast,
}));

vi.mock("../components/layout/AppTopNav", () => ({
  default: ({ onHomeClick }: { onHomeClick: () => void }) => (
    <nav aria-label="Primary navigation">
      <button type="button" onClick={onHomeClick}>
        Home
      </button>
    </nav>
  ),
}));

vi.mock("./navDashboard/podcastRoutePreload", () => ({
  preloadPodcastRoute: navMocks.preloadPodcastRoute,
}));

describe("NavDashboard behavior", () => {
  beforeEach(() => {
    navMocks.navigate.mockReset();
    navMocks.subscribeToPodcast.mockReset();
    navMocks.subscribeContentProgressChanged.mockReset();
    navMocks.getDownloads.mockReset();
    navMocks.getEpubCatalog.mockReset();
    navMocks.getComicCatalog.mockReset();
    navMocks.getContinueItems.mockReset();
    navMocks.getPracticeToday.mockReset();
    navMocks.getSourceSummary.mockReset();
    navMocks.getLocalSourceLibrary.mockReset();
    navMocks.getPodcastFeeds.mockReset();
    navMocks.getEpubUnitsWithStatus.mockReset();
    navMocks.preloadPodcastRoute.mockReset();
    desktopRuntimeMocks.runtime = null;

    navMocks.subscribeContentProgressChanged.mockReturnValue(() => undefined);
    navMocks.preloadPodcastRoute.mockResolvedValue(undefined);
    navMocks.getDownloads.mockResolvedValue({ items: [] });
    navMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    navMocks.getComicCatalog.mockResolvedValue({ items: [] });
    navMocks.getPodcastFeeds.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue({
      schema_version: "1.0",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
    navMocks.getLocalSourceLibrary.mockResolvedValue(localReadingLibrary());
    navMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
    navMocks.getContinueItems.mockResolvedValue({
      items: [
        {
          id: "continue-reading",
          source_type: "epub",
          content_id: "time-machine",
          source_id: "epub:time-machine:0",
          source_collection_id: "reading",
          source_card_id: "builtin:reading:epub",
          mode: "reading",
          title: "The Time Machine",
          chapter_title: "Chapter 1",
          progress_percent: 42,
          path: "/reading?source_id=epub%3Atime-machine%3A0",
        },
      ],
    });
    navMocks.getPracticeToday.mockResolvedValue({
      day: {
        id: 1,
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 0,
        total_minutes: 0,
        sessions: [],
      },
      settings: {
        user_id: "u1",
        feedback_mode: "bilingual",
        difficulty_preference: "auto",
        reflection_prompt_enabled: true,
        skeleton_hints_enabled: true,
      },
      active_session: null,
    });
  });

  it("opens the unified audiobook hub from the Home collection", async () => {
    const user = userEvent.setup();
    navMocks.getSourceSummary.mockResolvedValue(sourceSummaryWithAudiobook());

    render(
      <MemoryRouter initialEntries={["/nav"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", { name: "Open Audiobook Sources" }),
    );

    expect(navMocks.navigate).toHaveBeenCalledWith("/audiobook");
  });

  it("refreshes only Reading Sources when an upload batch completes", async () => {
    navMocks.getSourceSummary
      .mockResolvedValueOnce(emptySourceSummary())
      .mockResolvedValueOnce(sourceSummaryWithReadingPreviews());

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Reading Sources");
    await waitFor(() =>
      expect(navMocks.getSourceSummary).toHaveBeenCalledTimes(1),
    );

    act(() => {
      notifyContentUploadBatchCompleted("dashboard-upload-test");
    });

    expect((await screen.findAllByText("Book One")).length).toBeGreaterThan(0);
    expect(navMocks.getContinueItems).toHaveBeenCalledTimes(1);
    expect(navMocks.getSourceSummary).toHaveBeenNthCalledWith(
      2,
      { collection: "reading", previewLimit: 12 },
      { force: true },
    );
  });

  it("opens a loaded continue item from the authenticated nav shell", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(navMocks.getContinueItems).toHaveBeenCalled();
    });

    expect(
      await screen.findByText("Pick up where you left off."),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /^source$/i }),
    ).not.toBeInTheDocument();

    const continueButton = screen.getByRole("button", {
      name: /the time machine/i,
    });
    await user.click(continueButton);

    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith(
        "/reading?source_id=epub%3Atime-machine%3A0",
      );
    });
  });

  it("reloads continue items after EPUB progress changes", async () => {
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(navMocks.getContinueItems).toHaveBeenCalledTimes(1);
    });
    const progressListener = navMocks.subscribeContentProgressChanged.mock
      .calls[0]?.[0] as ((event: { sourceType: string }) => void) | undefined;
    expect(progressListener).toBeTypeOf("function");

    await act(async () => {
      progressListener?.({ sourceType: "epub" });
    });

    await waitFor(() => {
      expect(navMocks.getContinueItems).toHaveBeenCalledTimes(2);
    });
  });

  it("reserves scrollport and slot space for a fanned continue card", async () => {
    navMocks.getContinueItems.mockResolvedValue({
      items: [
        {
          id: "continue-reading-2",
          source_type: "epub",
          content_id: "time-machine",
          source_id: "epub:time-machine:1",
          source_collection_id: "reading",
          source_card_id: "epub:time-machine",
          mode: "reading",
          title: "The Time Machine",
          chapter_title: "Chapter 2",
          progress_percent: 42,
          updated_at: "2026-07-28T12:00:00Z",
          path: "/reading?source_id=epub%3Atime-machine%3A1",
        },
        {
          id: "continue-reading-1",
          source_type: "epub",
          content_id: "time-machine",
          source_id: "epub:time-machine:0",
          source_collection_id: "reading",
          source_card_id: "epub:time-machine",
          mode: "reading",
          title: "The Time Machine",
          chapter_title: "Chapter 1",
          progress_percent: 21,
          updated_at: "2026-07-28T11:00:00Z",
          path: "/reading?source_id=epub%3Atime-machine%3A0",
        },
      ],
    });

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    const rail = await screen.findByTestId("continue-items-rail");
    expect(rail).toHaveClass("pt-5");

    const stackedSlot = rail.querySelector<HTMLElement>(
      '[data-continue-card-layout="stacked"]',
    );
    expect(stackedSlot).toHaveClass(
      "min-w-[180px]",
      "max-w-[180px]",
      "sm:min-w-[224px]",
      "sm:max-w-[224px]",
    );
    expect(
      stackedSlot?.querySelector('[data-continue-card-copy="true"]'),
    ).toHaveClass(
      "mt-2",
      "sm:mt-3",
      "w-[132px]",
      "self-center",
      "sm:w-[170px]",
    );
  });

  it("keeps next-chapter handoff spacing close to a single cover", async () => {
    navMocks.getContinueItems.mockResolvedValue({
      items: [
        {
          id: "continue-reading-next-chapter",
          source_type: "epub",
          content_id: "time-machine",
          source_id: "epub:time-machine:1",
          source_collection_id: "reading",
          source_card_id: "epub:time-machine",
          mode: "reading",
          title: "The Time Machine",
          subtitle: "Next in Reading - Chapter 2",
          progress_percent: 0,
          updated_at: "2026-07-28T12:00:00Z",
          path: "/reading?source_id=epub%3Atime-machine%3A1",
          next_chapter_handoff: {
            kind: "completed_to_next",
            completed_source_id: "epub:time-machine:0",
            completed_unit_index: 0,
            completed_chapter_title: "Chapter 1",
            completed_subtitle: "Completed - Chapter 1",
          },
        },
      ],
    });

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    const rail = await screen.findByTestId("continue-items-rail");
    const handoffSlot = rail.querySelector<HTMLElement>(
      '[data-continue-card-layout="stacked"]',
    );
    expect(handoffSlot).toHaveClass(
      "min-w-[156px]",
      "max-w-[156px]",
      "sm:min-w-[194px]",
      "sm:max-w-[194px]",
    );
  });

  it("does not load or render Today Practice on the dashboard", async () => {
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(navMocks.getContinueItems).toHaveBeenCalled();
    });
    expect(screen.queryByText("Today Practice")).not.toBeInTheDocument();
    expect(navMocks.getPracticeToday).not.toHaveBeenCalled();
  });

  it("prioritizes the first continue cover that actually has artwork", async () => {
    navMocks.getContinueItems.mockResolvedValue({
      items: [
        {
          id: "continue-without-cover",
          source_type: "epub",
          content_id: "time-machine",
          source_id: "epub:time-machine:0",
          mode: "reading",
          title: "The Time Machine",
          chapter_title: "Chapter 1",
          progress_percent: 42,
          path: "/reading?source_id=epub%3Atime-machine%3A0",
          cover_image_url: null,
        },
        {
          id: "continue-with-cover",
          source_type: "epub",
          content_id: "atlantic",
          source_id: "epub:065eafb32f935ab9:0",
          mode: "reading",
          title: "Atlantic March 2026",
          chapter_title: "Chapter 1",
          progress_percent: 12,
          path: "/reading?source_id=epub%3A065eafb32f935ab9%3A0",
          cover_image_url:
            "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=cover.jpg",
        },
      ],
    });

    const { container } = render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Atlantic March 2026");

    await waitFor(() => {
      expect(
        container.querySelector<HTMLImageElement>(
          'img[src*="065eafb32f935ab9"]',
        ),
      ).not.toBeNull();
    });
    expect(navMocks.getComicCatalog).not.toHaveBeenCalled();
    expect(navMocks.getPodcastFeeds).not.toHaveBeenCalled();

    const cover = container.querySelector<HTMLImageElement>(
      'img[src*="065eafb32f935ab9"]',
    );
    expect(cover).toHaveAttribute("loading", "eager");
    expect(cover).toHaveAttribute("fetchpriority", "high");
  });

  it("keeps displayed continue covers during refresh and removes deleted entries when validation finishes", async () => {
    const user = userEvent.setup();
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    const reloadContinue = createDeferred<{ items: unknown[] }>();
    navMocks.getContinueItems
      .mockResolvedValueOnce({
        items: [
          {
            id: "continue-with-stale-cover",
            source_type: "epub",
            content_id: "atlantic",
            source_id: "epub:065eafb32f935ab9:0",
            mode: "reading",
            title: "Atlantic March 2026",
            chapter_title: "Chapter 1",
            progress_percent: 12,
            path: "/reading?source_id=epub%3A065eafb32f935ab9%3A0",
            cover_image_url:
              "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=stale-cover.jpg",
          },
        ],
      })
      .mockReturnValueOnce(reloadContinue.promise);

    const { container } = render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Atlantic March 2026");
    expect(
      container.querySelector<HTMLImageElement>('img[src*="stale-cover"]'),
    ).not.toBeNull();

    await user.click(screen.getByRole("button", { name: /Reading Sources/i }));
    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Home" }));

    expect(navMocks.getContinueItems).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole("status", { name: /loading home dashboard/i }),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector<HTMLImageElement>('img[src*="stale-cover"]'),
    ).not.toBeNull();
    await act(async () => {
      reloadContinue.resolve({ items: [] });
    });
    expect(
      container.querySelector<HTMLImageElement>('img[src*="stale-cover"]'),
    ).toBeNull();
    windowScrollTo.mockRestore();
  });

  it("prioritizes the first reading collection cover on direct collection load", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getLocalSourceLibrary.mockResolvedValue(
      localReadingLibrary([
        readingShelfItem("065eafb32f935ab9", "Atlantic March 2026", {
          cover: {
            thumbnail_url:
              "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=cover.jpg",
          },
        }),
      ]),
    );

    const { container } = render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Reading Sources");
    await waitFor(() => {
      expect(navMocks.getLocalSourceLibrary).toHaveBeenCalledWith(
        {
          sourceId: "builtin:reading:local",
          itemsLimit: 36,
          itemsOffset: 0,
          includeCollections: false,
        },
        expect.any(AbortSignal),
      );
    });
    await waitFor(() => {
      expect(
        container.querySelector<HTMLImageElement>(
          'img[src*="065eafb32f935ab9"]',
        ),
      ).not.toBeNull();
    });
    const cover = container.querySelector<HTMLImageElement>(
      'img[src*="065eafb32f935ab9"]',
    );
    expect(cover).not.toBeNull();
    expect(cover).toHaveAttribute("loading", "eager");
    expect(cover).toHaveAttribute("fetchpriority", "high");
  });

  it("requests one bounded local shelf page for reading collection details", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getLocalSourceLibrary.mockResolvedValue(
      localReadingLibrary([readingShelfItem("local-book", "Local Book")]),
    );

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    const collectionHeading = await screen.findByRole("heading", {
      name: "Reading Sources",
    });
    expect(collectionHeading).toHaveTextContent(/^Reading Sources$/);
    await waitFor(() => {
      expect(screen.getAllByText("Local Book").length).toBeGreaterThan(0);
    });
    expect(navMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);
    expect(navMocks.getLocalSourceLibrary).toHaveBeenCalledWith(
      {
        sourceId: "builtin:reading:local",
        itemsLimit: 36,
        itemsOffset: 0,
        includeCollections: false,
      },
      expect.any(AbortSignal),
    );
    expect(navMocks.getEpubCatalog).not.toHaveBeenCalled();
    expect(navMocks.getSourceSummary).not.toHaveBeenCalledWith({
      collection: "reading",
      previewLimit: 5000,
    });
  });

  it("restores the Reading Sources scroll position after returning from a book", async () => {
    const user = userEvent.setup();
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );
    navMocks.getLocalSourceLibrary.mockResolvedValue(
      localReadingLibrary([
        readingShelfItem("book-one", "Book One"),
        readingShelfItem("book-two", "Book Two"),
      ]),
    );

    const { container } = render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
    });
    const scrollRoot = container.querySelector<HTMLDivElement>(
      '[data-testid="nav-dashboard-scroll-root"]',
    );
    expect(scrollRoot).not.toBeNull();
    if (!scrollRoot) return;

    Object.defineProperty(scrollRoot, "scrollTop", {
      configurable: true,
      value: 640,
      writable: true,
    });
    const scrollTo = vi.fn((options?: ScrollToOptions) => {
      scrollRoot.scrollTop = options?.top ?? 0;
    });
    Object.defineProperty(scrollRoot, "scrollTo", {
      configurable: true,
      value: scrollTo,
    });

    await user.click(screen.getByRole("button", { name: /Book One/i }));
    expect(
      await screen.findByRole("button", { name: /Back to Sources/i }),
    ).toBeVisible();
    expect(scrollRoot.scrollTop).toBe(0);

    await user.click(screen.getByRole("button", { name: /Back to Sources/i }));
    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
    windowScrollTo.mockRestore();

    expect(scrollRoot.scrollTop).toBe(640);
  });

  it("keeps collection loading visible while collection details are still loading", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const detailPage = createDeferred<ReturnType<typeof localReadingLibrary>>();
    navMocks.getLocalSourceLibrary.mockReturnValue(detailPage.promise);

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(navMocks.getLocalSourceLibrary).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("status", { name: /loading reading sources/i }),
    ).toBeVisible();

    detailPage.resolve(
      localReadingLibrary([
        readingShelfItem("065eafb32f935ab9", "Atlantic March 2026"),
      ]),
    );
    await waitFor(() => {
      expect(screen.getAllByText("Atlantic March 2026").length).toBeGreaterThan(
        0,
      );
    });
  });

  it("shows collection loading instead of the home skeleton when Reading Sources opens before home critical data finishes", async () => {
    const critical = createDeferred<{ items: unknown[] }>();
    navMocks.getContinueItems.mockReturnValue(critical.promise);
    const detailPage = createDeferred<ReturnType<typeof localReadingLibrary>>();
    navMocks.getLocalSourceLibrary.mockReturnValue(detailPage.promise);

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Reading Sources")).toBeVisible();
    expect(
      screen.getByRole("status", { name: /loading reading sources/i }),
    ).toBeVisible();
    expect(
      screen.queryByRole("status", { name: /loading home dashboard/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: /loading source collections/i }),
    ).not.toBeInTheDocument();
  });

  it.each([
    {
      route: "/nav?collection=reading",
      title: "Reading Sources",
      label: /loading reading sources/i,
      setup: () => {
        const detailPage =
          createDeferred<ReturnType<typeof localReadingLibrary>>();
        navMocks.getLocalSourceLibrary.mockReturnValue(detailPage.promise);
      },
    },
    {
      route: "/nav?collection=audiobook",
      title: "Audiobook Sources",
      label: /loading audiobook sources/i,
      setup: () => {
        const detailSummary =
          createDeferred<ReturnType<typeof emptySourceSummary>>();
        navMocks.getSourceSummary.mockImplementation(
          async (options?: { collection?: string; previewLimit?: number }) => {
            if (options?.collection === "audiobook") {
              return detailSummary.promise;
            }
            return emptySourceSummary();
          },
        );
      },
    },
    {
      route: "/nav?collection=visual-reading",
      title: "Visual Reading",
      label: /loading visual reading sources/i,
      setup: () => {
        const detailSummary =
          createDeferred<ReturnType<typeof emptySourceSummary>>();
        navMocks.getSourceSummary.mockImplementation(
          async (options?: { collection?: string; previewLimit?: number }) => {
            if (options?.collection === "visual-reading") {
              return detailSummary.promise;
            }
            return emptySourceSummary();
          },
        );
      },
    },
  ])(
    "shows collection-specific loading for $title direct loads",
    async ({ route, title, label, setup }) => {
      navMocks.getContinueItems.mockResolvedValue({ items: [] });
      setup();

      render(
        <MemoryRouter initialEntries={[route]}>
          <NavDashboard />
        </MemoryRouter>,
      );

      expect(await screen.findByText(title)).toBeVisible();
      expect(screen.getByRole("status", { name: label })).toBeVisible();
      expect(
        screen.queryByRole("status", { name: /loading source collections/i }),
      ).not.toBeInTheDocument();
    },
  );

  it("uses podcast hub opening instead of book-source skeletons for Podcast Sources", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });

    render(
      <MemoryRouter initialEntries={["/nav?collection=podcast"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Opening Podcast Sources")).toBeVisible();
    expect(
      screen.queryByRole("status", { name: /loading reading sources/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: /loading audiobook sources/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: /loading visual reading sources/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: /loading sources/i }),
    ).not.toBeInTheDocument();
  });

  it("links empty Reading Sources to the source library", async () => {
    const user = userEvent.setup();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(emptySourceSummary());

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("No sources found")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Open Sources/i }));

    expect(navMocks.navigate).toHaveBeenCalledWith("/sources");
  });

  it("switches from the home Reading Sources card to source-card loading", async () => {
    const user = userEvent.setup();
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const detailPage = createDeferred<ReturnType<typeof localReadingLibrary>>();
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithCountsButNoPreviews(),
    );
    navMocks.getLocalSourceLibrary.mockReturnValue(detailPage.promise);

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", { name: /open reading sources/i }),
    );

    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
    expect(
      screen.getByRole("status", { name: /loading reading sources/i }),
    ).toBeVisible();
    expect(
      screen.queryByRole("status", { name: /loading source collections/i }),
    ).not.toBeInTheDocument();
    windowScrollTo.mockRestore();
  });

  it("opens a collection from the home collection strip header", async () => {
    const user = userEvent.setup();
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("Book One")).length).toBeGreaterThan(0);
    await user.click(
      screen.getByRole("button", { name: /open reading sources/i }),
    );

    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
    windowScrollTo.mockRestore();
  });

  it("omits the Explore Collections heading above home source strips", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open reading sources/i });
    expect(screen.queryByText("Explore Collections")).not.toBeInTheDocument();
  });

  it("shows only the inline guide for an empty home and opens podcast discovery", async () => {
    const user = userEvent.setup();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(emptySourceSummary());
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: "Setup guide" }),
    ).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    expect(
      screen.queryByText("Pick up where you left off."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Open Reading Sources/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Add an audiobook/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Find a podcast" }));
    expect(navMocks.navigate).toHaveBeenCalledWith("/podcast/search");
  });

  it("provides real book-folder instructions and refresh in Local-Only mode", async () => {
    const user = userEvent.setup();
    desktopRuntimeMocks.runtime = {
      isDesktop: true,
      desktopRuntimeMode: "local-only",
    };
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(emptySourceSummary());
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole("button", { name: "Add a book" }));
    expect(screen.getByText("library/books")).toBeVisible();
    const reads = navMocks.getSourceSummary.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(navMocks.getSourceSummary.mock.calls.length).toBeGreaterThan(
        reads,
      ),
    );
    expect(navMocks.navigate).not.toHaveBeenCalledWith("/sources");
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
  });

  it("shows only populated collections and uses actual inventory for step one", async () => {
    const user = userEvent.setup();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "1",
    );
    expect(screen.getByRole("button", { name: "Book One" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Open Podcast Sources/i }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open your library" }));
    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
  });

  it("never shows new-user setup while source inventory is unresolved or failed", async () => {
    const pending = createDeferred<ReturnType<typeof emptySourceSummary>>();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockReturnValue(pending.promise);
    const view = render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    await waitFor(() => expect(navMocks.getSourceSummary).toHaveBeenCalled());
    expect(
      screen.queryByRole("heading", { name: "Setup guide" }),
    ).not.toBeInTheDocument();
    view.unmount();
    navMocks.getSourceSummary.mockRejectedValue(
      new Error("private server details"),
    );
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Sources unavailable")).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Setup guide" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("private server details"),
    ).not.toBeInTheDocument();
  });

  it("shows browse cards when counts exist but previews are unavailable", async () => {
    const user = userEvent.setup();
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithCountsButNoPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    const browseReading = await screen.findByRole("button", {
      name: /Browse all Reading Sources/i,
    });
    expect(screen.getByText(/1 source available/i)).toBeVisible();
    expect(
      screen.queryByText(/Add an EPUB for reading and sentence study/i),
    ).not.toBeInTheDocument();

    await user.click(browseReading);
    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
    windowScrollTo.mockRestore();
  });

  it("shows icon-only hub hints for Podcast Sources on the home strips", async () => {
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open podcast sources/i });
    expect(screen.getByTestId("collection-hub-hints-podcast")).toBeVisible();
    expect(screen.queryByTestId("collection-hub-hints-reading")).toBeNull();
  });

  it("opens a collection when the home collection header chevron is clicked", async () => {
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    const openButton = await screen.findByRole("button", {
      name: /open reading sources/i,
    });
    const chevron = openButton.querySelector("svg");

    expect(chevron).not.toBeNull();
    fireEvent.click(chevron as SVGElement);

    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
    windowScrollTo.mockRestore();
  });

  it("requests enough source previews for home collection strips", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open reading sources/i });
    expect(navMocks.getSourceSummary).toHaveBeenCalledWith(
      { previewLimit: 12 },
      expect.objectContaining({
        force: false,
        onData: expect.any(Function),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("reserves Continue while only the eight-hour-old source summary can restore", async () => {
    // Continue expires for restoration after 15 minutes; source summaries do not.
    const pending = createDeferred<{ items: ContinueApiItem[] }>();
    const cached = projectNavigationSummary(sourceSummaryWithReadingPreviews());
    navMocks.getContinueItems.mockReturnValue(pending.promise);
    navMocks.getSourceSummary.mockImplementation(
      (_options: unknown, read: NavigationReadOptions<NavigationSummary>) => {
        read.onData?.({
          data: cached,
          source: "disk",
          stale: true,
          refreshFailed: false,
          updatedAt: Date.now() - 8 * 60 * 60_000,
        });
        return new Promise(() => undefined);
      },
    );
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "Book One" });
    expect(screen.queryByRole("heading", { name: "Home" })).toBeNull();
    expect(
      screen.getByRole("status", { name: /loading home dashboard/i }),
    ).toBeVisible();
    await act(async () => {
      pending.resolve({
        items: [
          {
            id: "resume-book",
            source_type: "epub",
            content_id: "book-one",
            source_id: "epub:book-one:0",
            mode: "reading",
            title: "Resume book",
            path: "/reading?book_id=book-one",
          },
        ],
      });
    });
    expect(screen.getByText("Pick up where you left off.")).toBeVisible();
    expect(
      screen.queryByRole("status", { name: /loading home dashboard/i }),
    ).toBeNull();
  });

  it("keeps sources mounted and treats a silent Continue retry as loading, not empty", async () => {
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );
    navMocks.getContinueItems.mockRejectedValueOnce(
      new CacheReadError("unavailable"),
    );
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    await screen.findByText("We couldn't load your home screen. Try again.");
    const source = screen.getByRole("button", { name: "Book One" });
    const retry = createDeferred<{ items: ContinueApiItem[] }>();
    navMocks.getContinueItems.mockReturnValue(retry.promise);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      screen.getByRole("status", { name: /loading home dashboard/i }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Home" })).toBeNull();
    expect(screen.getByRole("button", { name: "Book One" })).toBe(source);
    await act(async () => retry.resolve({ items: [] }));
    expect(
      screen.queryByRole("status", { name: /loading home dashboard/i }),
    ).toBeNull();
    expect(screen.getByRole("heading", { name: "Home" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Book One" })).toBe(source);
  });

  it("keeps admitted sources past cache age while refresh is pending", async () => {
    vi.useFakeTimers();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const cached = projectNavigationSummary(sourceSummaryWithReadingPreviews());
    const pending = createDeferred<NavigationSummary>();
    navMocks.getSourceSummary.mockImplementation(
      (_options: unknown, read: NavigationReadOptions<NavigationSummary>) => {
        read.onData?.({
          data: cached,
          source: "disk",
          stale: true,
          refreshFailed: false,
          updatedAt:
            Date.now() -
            CLIENT_CACHE_LIMITS.domains.navigation.displayMs +
            1000,
        });
        return pending.promise.then((data) => {
          read.onData?.({
            data,
            source: "network",
            stale: false,
            refreshFailed: false,
            updatedAt: Date.now(),
          });
          return data;
        });
      },
    );
    const view = render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1001);
      });
      expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
      await act(async () => {
        pending.resolve(cached);
      });
      expect(screen.getAllByText("Book One").length).toBeGreaterThan(0);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("keeps Continue past fifteen minutes and failed validation, but honors a real denial", async () => {
    vi.useFakeTimers();
    const item: ContinueApiItem = {
      id: "reading-clock-book",
      content_id: "clock-book",
      source_type: "epub",
      source_id: "epub:clock-book:0",
      mode: "reading",
      title: "Clock book",
      progress_percent: 42,
      path: "/reading?source_id=epub%3Aclock-book%3A0",
    };
    const pending = createDeferred<{ items: ContinueApiItem[] }>();
    navMocks.getSourceSummary.mockResolvedValue(emptySourceSummary());
    navMocks.getContinueItems.mockImplementation(
      (read: NavigationReadOptions<{ items: ContinueApiItem[] }>) => {
        read.onData?.({
          data: { items: [item] },
          source: "disk",
          stale: true,
          refreshFailed: false,
          updatedAt:
            Date.now() -
            CLIENT_CACHE_LIMITS.domains["user-state-preview"].displayMs +
            1000,
        });
        return pending.promise;
      },
    );
    const view = render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const title = screen.getAllByText("Clock book")[0];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(16 * 60_000);
      });
      expect(screen.getAllByText("Clock book")[0]).toBe(title);
      expect(navMocks.getContinueItems).toHaveBeenCalledTimes(1);
      await act(async () => {
        pending.reject(new CacheReadError("unavailable"));
      });
      expect(screen.getAllByText("Clock book")[0]).toBe(title);
      expect(
        screen.queryByText("We couldn't load your home screen. Try again."),
      ).not.toBeInTheDocument();
      navMocks.getContinueItems.mockResolvedValue({
        items: [{ ...item, title: "Updated clock book" }],
      });
      await act(async () => {
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getAllByText("Updated clock book")[0]).toBe(title);
      navMocks.getContinueItems.mockRejectedValue(
        new CacheReadError("forbidden"),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.queryAllByText("Updated clock book")).toHaveLength(0);
      expect(
        screen.getByText("We couldn't load your home screen. Try again."),
      ).toBeInTheDocument();
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("enters a collection when a mobile strip is pulled past the right edge and released", async () => {
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("Book One")).length).toBeGreaterThan(0);
    const rail = screen.getByTestId("collection-strip-rail-reading");
    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(rail, "clientWidth", {
      configurable: true,
      value: 300,
    });
    Object.defineProperty(rail, "scrollWidth", {
      configurable: true,
      value: 500,
    });

    fireEvent.touchStart(rail, { touches: [{ clientX: 120, clientY: 20 }] });
    fireEvent.touchMove(rail, { touches: [{ clientX: 0, clientY: 20 }] });
    fireEvent.touchEnd(rail);

    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
    windowScrollTo.mockRestore();
  });

  it("shows a stronger mobile pull affordance before entering a collection", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("Book One")).length).toBeGreaterThan(0);
    const rail = screen.getByTestId("collection-strip-rail-reading");
    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(rail, "clientWidth", {
      configurable: true,
      value: 300,
    });
    Object.defineProperty(rail, "scrollWidth", {
      configurable: true,
      value: 500,
    });

    fireEvent.touchStart(rail, { touches: [{ clientX: 120, clientY: 20 }] });
    fireEvent.touchMove(rail, { touches: [{ clientX: 0, clientY: 20 }] });

    const affordance = screen.getByTestId("collection-pull-affordance-reading");
    expect(affordance).toHaveAttribute("data-pull-state", "ready");
    expect(rail.style.transform).toBe("");
    expect(affordance.className).not.toContain("bg-[linear-gradient");
    const progressButton = affordance.firstElementChild as HTMLElement;
    expect(progressButton.className).toContain("bg-[conic-gradient");
    expect(progressButton.style.getPropertyValue("--pull-progress")).toBe("1");
    expect(progressButton.className).toContain("scale-110");
  });

  it("rolls mobile pull progress back when the same gesture returns below threshold", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("Book One")).length).toBeGreaterThan(0);
    const rail = screen.getByTestId("collection-strip-rail-reading");
    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(rail, "clientWidth", {
      configurable: true,
      value: 300,
    });
    Object.defineProperty(rail, "scrollWidth", {
      configurable: true,
      value: 500,
    });

    fireEvent.touchStart(rail, { touches: [{ clientX: 120, clientY: 20 }] });
    fireEvent.touchMove(rail, { touches: [{ clientX: 0, clientY: 20 }] });

    const affordance = screen.getByTestId("collection-pull-affordance-reading");
    const progressButton = affordance.firstElementChild as HTMLElement;
    expect(affordance).toHaveAttribute("data-pull-state", "ready");
    expect(progressButton.style.getPropertyValue("--pull-progress")).toBe("1");

    fireEvent.touchMove(rail, { touches: [{ clientX: 120, clientY: 20 }] });

    expect(affordance).toHaveAttribute("data-pull-state", "resting");
    expect(progressButton.style.getPropertyValue("--pull-progress")).toBe("0");
    expect(progressButton.className).toContain("scale-95");
  });

  it("pages a desktop collection strip to the right without exposing a scrollbar", async () => {
    const user = userEvent.setup();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open reading sources/i });
    const rail = screen.getByTestId("collection-strip-rail-reading");
    const scrollTo = vi.fn();
    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 100,
    });
    Object.defineProperty(rail, "clientWidth", {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(rail, "scrollWidth", {
      configurable: true,
      value: 1200,
    });
    Object.defineProperty(rail, "scrollTo", {
      configurable: true,
      value: scrollTo,
    });

    fireEvent.scroll(rail);
    const rightButton = screen.getByRole("button", {
      name: /scroll reading sources right/i,
    });
    expect(rightButton.className).toContain("h-[156px]");
    expect(rightButton.className).toContain("sm:h-[192px]");
    await user.click(rightButton);

    expect(scrollTo).toHaveBeenCalledWith({
      left: 500,
      behavior: "smooth",
    });
  });

  it("pages a desktop collection strip to the end when less than one page remains", async () => {
    const user = userEvent.setup();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open reading sources/i });
    const rail = screen.getByTestId("collection-strip-rail-reading");
    const scrollTo = vi.fn();
    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 620,
    });
    Object.defineProperty(rail, "clientWidth", {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(rail, "scrollWidth", {
      configurable: true,
      value: 1200,
    });
    Object.defineProperty(rail, "scrollTo", {
      configurable: true,
      value: scrollTo,
    });

    fireEvent.scroll(rail);
    await user.click(
      screen.getByRole("button", { name: /scroll reading sources right/i }),
    );

    expect(scrollTo).toHaveBeenCalledWith({
      left: 700,
      behavior: "smooth",
    });
  });

  it("keeps the right paging control until smooth scroll actually reaches the end", async () => {
    const user = userEvent.setup();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open reading sources/i });
    const rail = screen.getByTestId("collection-strip-rail-reading");
    const scrollTo = vi.fn();
    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 620,
    });
    Object.defineProperty(rail, "clientWidth", {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(rail, "scrollWidth", {
      configurable: true,
      value: 1200,
    });
    Object.defineProperty(rail, "scrollTo", {
      configurable: true,
      value: scrollTo,
    });

    fireEvent.scroll(rail);
    await user.click(
      screen.getByRole("button", { name: /scroll reading sources right/i }),
    );

    expect(
      screen.queryByRole("button", { name: /enter reading sources/i }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /scroll reading sources right/i }),
    ).toBeVisible();

    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 700,
    });
    fireEvent.scroll(rail);

    expect(
      screen.getByRole("button", { name: /enter reading sources/i }),
    ).toBeVisible();
  });

  it("shows an enter collection control when a desktop strip reaches the end", async () => {
    const user = userEvent.setup();
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open reading sources/i });
    const rail = screen.getByTestId("collection-strip-rail-reading");
    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 700,
    });
    Object.defineProperty(rail, "clientWidth", {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(rail, "scrollWidth", {
      configurable: true,
      value: 1200,
    });

    fireEvent.scroll(rail);
    const enterButton = screen.getByRole("button", {
      name: /enter reading sources/i,
    });
    expect(enterButton.className).toContain("bg-[linear-gradient(90deg");
    expect(enterButton.className).not.toContain("surface-canvas");
    expect(enterButton.className).toContain("action-primary-bg");
    expect(enterButton.className).toContain("backdrop-blur");
    expect(enterButton.className).toContain("h-[156px]");
    expect(enterButton.className).toContain("sm:h-[192px]");
    expect(enterButton.className).toContain("transition-[opacity,transform]");
    expect(enterButton.className).toContain("translate-x-0");
    await user.click(enterButton);

    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();
    windowScrollTo.mockRestore();
  });

  it("allows vertical page gestures to pass through the mobile cover strip", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open reading sources/i });
    const rail = screen.getByTestId("collection-strip-rail-reading");

    expect(rail.className).toContain("touch-auto");
    expect(rail.className).not.toContain("touch-pan-x");
  });

  it("shows source loading state for direct source links until the exact shelf item is available", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const detailPage = createDeferred<ReturnType<typeof localReadingLibrary>>();
    navMocks.getLocalSourceLibrary.mockReturnValue(detailPage.promise);

    render(
      <MemoryRouter
        initialEntries={[
          "/nav?collection=reading&source=epub:902:065eafb32f935ab9",
        ]}
      >
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(navMocks.getLocalSourceLibrary).toHaveBeenCalledWith(
        expect.objectContaining({ itemId: "065eafb32f935ab9" }),
        expect.any(AbortSignal),
      );
    });
    expect(
      screen.getByRole("status", { name: /loading reading sources/i }),
    ).toBeVisible();

    detailPage.resolve(
      localReadingLibrary([
        readingShelfItem("065eafb32f935ab9", "Atlantic March 2026"),
      ]),
    );
    expect(await screen.findByText("Study Modes")).toBeVisible();
  });

  it("shows a source problem instead of study modes when EPUB detail loading fails", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getLocalSourceLibrary.mockResolvedValue(
      localReadingLibrary([readingShelfItem("local-book-drm", "DRM Book")]),
    );
    navMocks.getEpubUnitsWithStatus.mockRejectedValue(
      new Error("Local book conversion failed"),
    );

    render(
      <MemoryRouter
        initialEntries={[
          "/nav?collection=reading&source=epub:902:local-book-drm",
        ]}
      >
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Source unavailable")).toBeVisible();
    expect(
      screen.getAllByText("We couldn't load this book's details. Try again.")
        .length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Local book conversion failed")).toBeNull();
    expect(screen.queryByText("Immersive Reading")).not.toBeInTheDocument();
  });

  it("does not request EPUB unit status for a known problem source", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getLocalSourceLibrary.mockResolvedValue(
      localReadingLibrary([
        readingShelfItem("local-book-drm", "DRM Book", {
          mode_capabilities: {
            reading: "derivable",
            sentence_study: "derivable",
          },
          source_format: "azw3",
          index_status: "failed",
          index_error: "AZW3 DRM blocked. Import a DRM-free EPUB instead.",
        }),
      ]),
    );

    render(
      <MemoryRouter
        initialEntries={[
          "/nav?collection=reading&source=epub:902:local-book-drm",
        ]}
      >
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Source unavailable")).toBeVisible();
    expect(navMocks.getEpubUnitsWithStatus).not.toHaveBeenCalled();
  });

  it("prioritizes the active source cover on direct source load", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getLocalSourceLibrary.mockResolvedValue(
      localReadingLibrary([
        readingShelfItem("065eafb32f935ab9", "Atlantic March 2026", {
          cover: {
            thumbnail_url:
              "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=cover.jpg",
          },
        }),
      ]),
    );

    const { container } = render(
      <MemoryRouter
        initialEntries={[
          "/nav?collection=reading&source=epub:903:065eafb32f935ab9",
        ]}
      >
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Study Modes");
    await waitFor(() => {
      expect(
        container.querySelector<HTMLImageElement>(
          'img[src*="065eafb32f935ab9"]',
        ),
      ).not.toBeNull();
    });
    const cover = container.querySelector<HTMLImageElement>(
      'img[src*="065eafb32f935ab9"]',
    );
    expect(cover).toHaveAttribute("loading", "eager");
    expect(cover).toHaveAttribute("fetchpriority", "high");
  });
});
