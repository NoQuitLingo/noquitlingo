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
import { Suspense } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aiConsentApi,
  notifyContentUploadBatchCompleted,
  publishApiMutation,
} from "@noquitlingo/api";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../test/localDataFixture";
import {
  snapshotLocalResource,
  registerNavigationPreparation,
} from "@noquitlingo/shared/local-data";
let business: WebLocalFixture;
let cacheStorage: ReturnType<typeof createMemoryCacheStorage>;
let removePreparation: (() => void) | undefined;
async function reopenBusiness() {
  removePreparation?.();
  cacheFixture.queries.dispose();
  cacheFixture.cache.dispose();
  cacheFixture.cache = new ClientReadCache(cacheStorage);
  cacheFixture.cache.setScope(
    createCacheScope("https://dashboard.test", "account-a"),
  );
  await business.reopen(cacheFixture.cache, true);
  cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
  removePreparation = registerNavigationPreparation(
    business.runtime,
    authFetch,
    {
      getItem: async (key) => localStorage.getItem(key),
      setItem: async (key, value) => {
        localStorage.setItem(key, value);
      },
      removeItem: async (key) => {
        localStorage.removeItem(key);
      },
    },
  );
}

import NavDashboard from "./NavDashboard";
import { ToastProvider } from "../components/ui/Toast";
vi.mock(
  "../components/CachedImage",
  () => import("../test/uncachedImageViewMock"),
);
import {
  CLIENT_CACHE_LIMITS,
  CacheReadError,
  projectNavigationSummary,
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  navigationContinueResource,
  navigationSummaryResource,
  type NavigationSummary,
} from "@noquitlingo/shared/client-cache";
import {
  createClientReadQueryClient,
  hideContinueBook,
} from "@noquitlingo/shared";
import { authFetch } from "../api/auth";

const cacheFixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  request: vi.fn(),
}));
const featureSettings = vi.hoisted(() => ({ betaFeaturesEnabled: true }));
vi.mock("@noquitlingo/shared/client-policy", () => ({
  useBetaOptInAvailable: () => true,
}));
vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({ state: { settings: featureSettings } }),
}));

vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => cacheFixture.cache,
  getWebClientReadQueryClient: () => cacheFixture.queries.client,
}));
vi.mock("../api/auth", async (original) => ({
  ...(await original<typeof import("../api/auth")>()),
  authFetch: cacheFixture.request,
}));
vi.mock("../utils/desktopBridge", () => ({ isDesktopRuntime: () => false }));
vi.mock("./audiobook/useStartAudiobookListening", () => ({
  useStartAudiobookListening: () => ({
    resolvingKey: null,
    start: vi.fn(),
  }),
}));

async function warmSummary(age: number) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - age);
  try {
    await business.runtime.synchronize(
      snapshotLocalResource(
        "navigation",
        navigationSummaryResource(authFetch, {
          locale: "en-US",
          previewLimit: 12,
        }),
      ),
      true,
    );
  } finally {
    clock.mockRestore();
  }
  await reopenBusiness();
}
async function warmContinue(age: number) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - age);
  try {
    await business.runtime.synchronize(
      snapshotLocalResource(
        "navigation",
        navigationContinueResource(authFetch, { locale: "en-US" }),
      ),
      true,
    );
  } finally {
    clock.mockRestore();
  }
  await reopenBusiness();
}

afterEach(() => {
  cleanup();
  removePreparation?.();
  business.dispose();
  cacheFixture.queries.dispose();
  cacheFixture.cache.dispose();
  vi.restoreAllMocks();
});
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

const navMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  subscribeToPodcast: vi.fn(),
  subscribeContentProgressChanged: vi.fn(),
  getContinueItems: vi.fn(),
  getSourceSummary: vi.fn(),
  preloadPodcastRoute: vi.fn(),
  openFilePicker: vi.fn(),
  uploadsEnabled: true,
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
vi.mock("../features/content-upload/ContentUploadExperience", () => {
  const useUploads = () => ({
    enabled: navMocks.uploadsEnabled,
    openFilePicker: navMocks.openFilePicker,
    snapshot: { items: [] },
  });
  return {
    useOptionalWebContentUploads: useUploads,
    useWebContentUploads: useUploads,
  };
});

vi.mock("@noquitlingo/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noquitlingo/shared")>();
  return {
    ...actual,
    subscribeContentProgressChanged: navMocks.subscribeContentProgressChanged,
    hideContinueBook: vi.fn(actual.hideContinueBook),
  };
});

vi.mock("../api/podcast", () => ({
  getCategories: async () => [],
  getTrendingPodcasts: async () => [],
  searchPodcasts: async () => [],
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
  beforeEach(async () => {
    cacheStorage = createMemoryCacheStorage();
    cacheFixture.cache = new ClientReadCache(cacheStorage, {
      now: () => Date.now(),
    });
    cacheFixture.cache.setScope(
      createCacheScope("https://dashboard.test", "account-a"),
    );
    business = await createWebLocalFixture(cacheFixture.cache);
    removePreparation = registerNavigationPreparation(
      business.runtime,
      authFetch,
      {
        getItem: async (key) => localStorage.getItem(key),
        setItem: async (key, value) => {
          localStorage.setItem(key, value);
        },
        removeItem: async (key) => {
          localStorage.removeItem(key);
        },
      },
    );
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    cacheFixture.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://fixture.test");
      const value = url.pathname.endsWith("/continue")
        ? await navMocks.getContinueItems()
        : await navMocks.getSourceSummary({
            previewLimit: Number(url.searchParams.get("preview_limit")),
          });
      return businessJson(value);
    });
    navMocks.navigate.mockReset();
    vi.mocked(hideContinueBook).mockClear();
    navMocks.subscribeToPodcast.mockReset();
    navMocks.subscribeContentProgressChanged.mockReset();
    navMocks.getContinueItems.mockReset();
    navMocks.getSourceSummary.mockReset();
    navMocks.preloadPodcastRoute.mockReset();
    navMocks.openFilePicker.mockReset();
    navMocks.uploadsEnabled = true;
    localStorage.clear();
    desktopRuntimeMocks.runtime = null;

    navMocks.subscribeContentProgressChanged.mockReturnValue(() => undefined);
    navMocks.preloadPodcastRoute.mockResolvedValue(undefined);
    navMocks.getSourceSummary.mockResolvedValue({
      schema_version: "1.0",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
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
  });

  it("waits for a pending Home source summary after a fast Continue failure", async () => {
    const continued = createDeferred<unknown>();
    const summary = createDeferred<unknown>();
    navMocks.getContinueItems.mockReturnValue(continued.promise);
    navMocks.getSourceSummary.mockReturnValue(summary.promise);
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(navMocks.getContinueItems).toHaveBeenCalled();
      expect(navMocks.getSourceSummary).toHaveBeenCalled();
    });

    await act(async () => continued.reject(new CacheReadError("unavailable")));
    expect(
      screen.getByRole("status", { name: "Loading source collections" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Home unavailable" }),
    ).not.toBeInTheDocument();

    await act(async () => summary.resolve(sourceSummaryWithReadingPreviews()));
    expect(
      await screen.findByRole("button", { name: "Book One" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Home unavailable", level: 1 }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Home unavailable", level: 2 }),
    ).toBeVisible();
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
      await screen.findByRole("button", { name: "Open Audiobooks" }),
    );

    expect(navMocks.navigate).toHaveBeenCalledWith("/audiobook");
  });

  it("shows Home podcast authors without treating a generic subtitle as an author", async () => {
    const summary = emptySourceSummary();
    navMocks.getSourceSummary.mockResolvedValue({
      ...summary,
      collections: {
        ...summary.collections,
        podcast: {
          count: 2,
          previews: [
            {
              id: "podcast:feed:1",
              source_type: "podcast",
              item_id: "1",
              title: "Harbor Stories",
              subtitle: "Harbor Studio",
            },
            {
              id: "podcast:feed:2",
              source_type: "podcast",
              item_id: "2",
              title: "A Quiet Coast",
              subtitle: "Podcast channel",
              cover_url: "https://example.test/cover.jpg",
            },
          ],
        },
      },
    });

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    const authored = await screen.findByRole("button", {
      name: "Harbor Stories",
    });
    expect(within(authored).getByText("Harbor Studio")).toBeVisible();
    expect(authored).toHaveAccessibleDescription("Harbor Studio");
    const noAuthor = screen.getByRole("button", { name: "A Quiet Coast" });
    expect(
      within(noAuthor).queryByText("Podcast channel"),
    ).not.toBeInTheDocument();
  });

  it("shows known book authors independently of cover artwork", async () => {
    const summary = emptySourceSummary();
    navMocks.getSourceSummary.mockResolvedValue({
      ...summary,
      collections: {
        ...summary.collections,
        reading: {
          count: 2,
          previews: [
            {
              id: "epub:1",
              source_type: "epub",
              item_id: "1",
              title: "The Letter",
              subtitle: "Amelia Reed",
            },
            {
              id: "epub:2",
              source_type: "epub",
              item_id: "2",
              title: "Book of Maps",
              subtitle: null,
            },
          ],
        },
        audiobook: {
          count: 1,
          previews: [
            {
              id: "audiobook:1",
              source_type: "audiobook",
              item_id: "1",
              title: "Mountain Tales",
              subtitle: "Ray Cole",
              cover_url: "https://example.test/mountain.jpg",
            },
          ],
        },
      },
    });
    render(
      <MemoryRouter initialEntries={["/nav"]}>
        <NavDashboard />
      </MemoryRouter>,
    );
    const epub = await screen.findByRole("button", { name: "The Letter" });
    const audiobook = screen.getByRole("button", { name: "Mountain Tales" });
    expect(within(epub).getByText("Amelia Reed")).toBeVisible();
    expect(epub).toHaveAccessibleDescription("Amelia Reed");
    expect(within(audiobook).getByText("Ray Cole")).toBeVisible();
    expect(audiobook).toHaveAccessibleDescription("Ray Cole");
    expect(
      screen.getByRole("button", { name: "Book of Maps" }),
    ).not.toHaveAccessibleDescription();
  });

  it("hides the empty Desktop Books shelf until a book is uploaded", async () => {
    desktopRuntimeMocks.runtime = {
      isDesktop: true,
      desktopRuntimeMode: "cloud",
    };
    const initial = createDeferred<ReturnType<typeof emptySourceSummary>>();
    const afterUpload = sourceSummaryWithReadingPreviews();
    afterUpload.collections.podcast.count = 1;
    navMocks.getSourceSummary
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(afterUpload);
    navMocks.getContinueItems.mockResolvedValue({
      items: [
        {
          id: "continue-podcast",
          source_type: "podcast",
          content_id: "42",
          mode: "podcast_normal",
          title: "A Quiet Coast",
          progress_percent: 32,
          path: "/podcast/player/42",
        },
      ],
    });

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /A Quiet Coast/ });
    expect(
      within(screen.getByTestId("continue-items-rail")).queryByRole("button", {
        name: /^Hide /,
      }),
    ).toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading source collections" }),
    ).toBeVisible();

    const populatedWithPodcasts = emptySourceSummary();
    populatedWithPodcasts.collections.podcast.count = 1;
    await act(async () => initial.resolve(populatedWithPodcasts));
    expect(
      await screen.findByRole("button", { name: "Open Podcast Hub" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Open Books" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open Library" }),
    ).not.toBeInTheDocument();

    act(() => {
      notifyContentUploadBatchCompleted(
        createCacheScope("https://dashboard.test", "account-a"),
      );
    });

    expect(
      await screen.findByRole("button", { name: "Book One" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Open Books" })).toBeVisible();
    expect(navMocks.getContinueItems).toHaveBeenCalledTimes(1);
    expect(navMocks.getSourceSummary).toHaveBeenNthCalledWith(2, {
      previewLimit: 12,
    });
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
      await screen.findByRole("heading", { name: "Continue learning" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /^source$/i }),
    ).not.toBeInTheDocument();

    const continueButton = screen.getByRole("button", {
      name: /Ch 1/i,
    });
    await user.click(continueButton);

    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith(
        "/reading?source_id=epub%3Atime-machine%3A0",
      );
    });
  });

  it("keeps an EPUB usable and reports a failed keyboard hide through the existing toast", async () => {
    const user = userEvent.setup();
    vi.mocked(hideContinueBook).mockRejectedValueOnce(
      new Error("local write failed"),
    );
    render(
      <MemoryRouter>
        <ToastProvider>
          <NavDashboard />
        </ToastProvider>
      </MemoryRouter>,
    );
    const rail = within(await screen.findByTestId("continue-items-rail"));
    const open = rail.getByRole("button", { name: /Ch 1/i });
    const hide = rail.getByRole("button", {
      name: "Hide The Time Machine from Continue learning",
    });
    expect(hide).not.toBeVisible();
    act(() => screen.getByRole("button", { name: "Home" }).focus());
    await user.tab();
    expect(open).toHaveFocus();
    expect(hide).toBeVisible();
    expect(open).toHaveAccessibleName(/Ch 1/i);
    await user.tab();
    expect(hide).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(open).toHaveFocus();
    expect(hide).not.toBeVisible();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText("Couldn’t hide the book. Try again."),
    ).toBeVisible();
    expect(open).toBeEnabled();
    expect(navMocks.navigate).not.toHaveBeenCalled();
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
    await screen.findByRole("heading", { name: "Continue learning" });
    await act(async () => {
      publishApiMutation(
        cacheFixture.cache.getScope(),
        "PUT",
        "/api/content/progress",
      );
    });

    await waitFor(() => {
      expect(navMocks.getContinueItems).toHaveBeenCalledTimes(2);
    });
  });

  it("hides a fanned EPUB from its own hover action without opening it or hiding the Library shelf", async () => {
    const user = userEvent.setup();
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );
    navMocks.getContinueItems.mockResolvedValue({
      items: [
        {
          id: "continue-reading-2",
          source_type: "epub",
          content_id: "time-machine",
          source_id: "epub:time-machine@u8:1",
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
    const open = within(rail).getByRole("button", {
      name: /unfinished chapters/i,
    });
    const hide = within(rail).getByRole("button", {
      name: "Hide The Time Machine from Continue learning",
    });
    expect(open.contains(hide)).toBe(false);
    expect(hide).not.toBeVisible();
    await user.hover(open);
    expect(hide).toBeVisible();
    // Only the front cover gives up its badge corner to the hide button.
    const frontBadges = within(rail).getByText("Ch 2").parentElement;
    expect(frontBadges).toHaveClass("sr-only");
    expect(within(rail).getByText("Ch 1").parentElement).not.toHaveClass(
      "sr-only",
    );
    await user.unhover(open);
    expect(hide).not.toBeVisible();
    expect(frontBadges).not.toHaveClass("sr-only");
    await screen.findByRole("button", { name: "Book One" });
    act(() => business.runtime.setAvailable(false));
    // user-event omits relatedTarget on pointerout between siblings.
    fireEvent.pointerOver(open, { pointerType: "mouse" });
    fireEvent.pointerOut(open, { pointerType: "mouse", relatedTarget: hide });
    expect(hide).toBeVisible();
    await user.click(hide);
    expect(hideContinueBook).toHaveBeenCalledExactlyOnceWith(
      "epub:time-machine@u8:1",
    );
    expect(navMocks.navigate).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByTestId("continue-items-rail")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Book One" })).toBeVisible();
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

    await user.click(screen.getByRole("button", { name: /Open Books/i }));
    expect(navMocks.navigate).toHaveBeenCalledWith("/library");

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
    // Query observer notifications can run after the response promise settles.
    await waitFor(() => {
      expect(
        container.querySelector<HTMLImageElement>('img[src*="stale-cover"]'),
      ).toBeNull();
    });
    windowScrollTo.mockRestore();
  });

  it.each([
    ["Books", "/library"],
    ["Audiobooks", "/audiobook"],
    ["Podcasts", "/podcast"],
    ["Comics (Beta)", "/comic"],
  ])(
    "opens the %s domain hub from its Home category header",
    async (title, path) => {
      const user = userEvent.setup();

      render(
        <MemoryRouter initialEntries={["/nav"]}>
          <NavDashboard />
        </MemoryRouter>,
      );

      await user.click(
        (await screen.findAllByRole("button", { name: `Open ${title}` }))[0]!,
      );

      expect(navMocks.navigate).toHaveBeenCalledWith(path);
    },
  );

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

    await screen.findByRole("button", { name: /open books/i });
    expect(screen.queryByText("Explore Collections")).not.toBeInTheDocument();
  });

  it("lets a learner skip the book step when the picker is unavailable", async () => {
    const user = userEvent.setup();
    navMocks.uploadsEnabled = false;
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    render(
      <MemoryRouter>
        <Suspense fallback={null}>
          <NavDashboard />
        </Suspense>
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole("button", { name: "Dictionary" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      screen.getByRole("button", { name: "Choose a file" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Skip to podcasts" }));
    expect(
      await screen.findByRole("button", { name: "Not now" }),
    ).toBeEnabled();
  });

  it.each(["web", "cloud", "local-only"] as const)(
    "uses the direct reading picker and completes shared setup for the %s owner",
    async (mode) => {
      const user = userEvent.setup();
      if (mode !== "web") {
        desktopRuntimeMocks.runtime = {
          isDesktop: true,
          desktopRuntimeMode: mode,
        };
      }
      const connectedScope = createCacheScope(
        "https://dashboard.test",
        "account-a",
      );
      const scope =
        mode === "local-only"
          ? createCacheScope("http://desktop.local", "local:setup-profile")
          : connectedScope;
      cacheFixture.cache.setScope(scope);
      // A dismissed browser checklist becomes completed setup, only for its owner.
      if (mode !== "cloud")
        localStorage.setItem(
          "home-setup-v1:https%3A%2F%2Fdashboard.test:account-a",
          "dismissed",
        );
      const saveConsent = vi
        .spyOn(aiConsentApi, "update")
        .mockResolvedValue({ choices: [] });
      navMocks.getContinueItems.mockResolvedValue({ items: [] });
      navMocks.getSourceSummary.mockResolvedValue(emptySourceSummary());
      render(
        <MemoryRouter>
          <Suspense fallback={null}>
            <NavDashboard />
          </Suspense>
        </MemoryRouter>,
      );
      if (mode === "web") {
        await user.click(
          await screen.findByRole("button", { name: "Setup guide" }),
        );
      }
      expect(
        await screen.findByRole("heading", {
          name: "Learn English with books and podcasts",
        }),
      ).toBeVisible();
      await user.click(
        screen.getByRole("button", {
          name: "Track your reading and listening time",
        }),
      );
      await user.click(screen.getByRole("button", { name: "Continue" }));
      expect(screen.getByRole("heading", { name: "Dictionary" })).toBeVisible();
      expect(screen.getByText("5 / 5")).toBeVisible();
      expect(screen.getByText("In-app lookup")).toBeVisible();
      expect(screen.getByText("Safari lookup on iPhone")).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Continue" }));
      await user.click(screen.getByRole("button", { name: "Choose a file" }));
      expect(navMocks.openFilePicker).toHaveBeenCalledExactlyOnceWith(
        "reading",
      );
      expect(screen.queryByText("library/books")).not.toBeInTheDocument();
      expect(navMocks.navigate).not.toHaveBeenCalledWith("/library");

      await user.click(
        screen.getByRole("button", { name: "Skip to podcasts" }),
      );
      await user.click(await screen.findByRole("button", { name: "Not now" }));
      expect(
        await screen.findByRole("button", { name: "Explain a phrase" }),
      ).toBeVisible();
      await user.click(
        screen.getByRole("button", {
          name: mode === "cloud" ? "Finish" : "Skip for now",
        }),
      );
      expect(saveConsent).not.toHaveBeenCalled();
      expect(
        await screen.findByRole("button", { name: "Setup guide" }),
      ).toBeVisible();
      expect(localStorage.getItem(`desktop-home-setup-v1:${scope}`)).toBe(
        "complete",
      );
      if (mode === "local-only") {
        expect(
          localStorage.getItem(`desktop-home-setup-v1:${connectedScope}`),
        ).toBeNull();
      }
    },
  );

  it("opens a populated shelf directly without a checklist or an empty Home heading", async () => {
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
    const book = await screen.findByRole("button", { name: "Book One" });
    expect(screen.queryByRole("heading", { name: "Home" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Setup guide" })).toBeNull();
    expect(book).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Open Podcasts/i }),
    ).not.toBeInTheDocument();
    await user.click(book);
    expect(navMocks.navigate).toHaveBeenCalledWith("/reading?book_id=book-one");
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
      screen.queryByRole("heading", {
        name: "Learn English with books and podcasts",
      }),
    ).not.toBeInTheDocument();
    view.unmount();
    await reopenBusiness();
    navMocks.getSourceSummary.mockRejectedValue(
      new Error("private server details"),
    );
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Library unavailable")).toBeVisible();
    expect(
      screen.queryByRole("heading", {
        name: "Learn English with books and podcasts",
      }),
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
      name: /Browse all Books/i,
    });
    expect(screen.getByText(/1 item available/i)).toBeVisible();
    expect(
      screen.queryByText(/Add an EPUB for reading and sentence study/i),
    ).not.toBeInTheDocument();

    await user.click(browseReading);
    expect(navMocks.navigate).toHaveBeenCalledWith("/library");
    windowScrollTo.mockRestore();
  });

  it("shows icon-only hub hints for Podcasts on the home strips", async () => {
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByRole("button", { name: /open podcasts/i });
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
      name: /open books/i,
    });
    const chevron = openButton.querySelector("svg");

    expect(chevron).not.toBeNull();
    fireEvent.click(chevron as SVGElement);

    expect(navMocks.navigate).toHaveBeenCalledWith("/library");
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

    await screen.findByRole("button", { name: /open books/i });
    expect(navMocks.getSourceSummary).toHaveBeenCalledWith({
      previewLimit: 12,
    });
  });

  it.each([false, true])(
    "does not infer onboarding between Continue commit and local publication (knownEmpty=%s)",
    async (knownEmpty) => {
      const pending = createDeferred<{ items: ContinueApiItem[] }>();
      const publication = createDeferred<void>();
      let holdRead = false;
      const query = business.storage.query.bind(business.storage);
      vi.spyOn(business.storage, "query").mockImplementation(
        async (scope, options) => {
          if (
            holdRead &&
            options.ids?.some((id) => id.includes("navigation-continue-v1"))
          )
            await publication.promise;
          return query(scope, options);
        },
      );
      const resource = snapshotLocalResource(
        "navigation",
        navigationContinueResource(authFetch, { locale: "en-US" }),
      );
      navMocks.getSourceSummary.mockResolvedValue(
        sourceSummaryWithReadingPreviews(),
      );
      navMocks.getContinueItems.mockReturnValue(pending.promise);
      try {
        render(
          <MemoryRouter>
            <NavDashboard />
          </MemoryRouter>,
        );
        const book = await screen.findByRole("button", { name: "Book One" });
        expect(
          screen.queryByRole("heading", {
            name: "Learn English with books and podcasts",
          }),
        ).not.toBeInTheDocument();
        holdRead = true;
        act(() =>
          pending.resolve({
            items: knownEmpty
              ? []
              : [
                  {
                    id: "book",
                    source_type: "epub",
                    content_id: "book",
                    mode: "reading",
                    title: "Continue book",
                    path: "/reading?source_id=epub:book:0",
                  },
                ],
          }),
        );
        await waitFor(() => {
          expect(business.runtime.refreshState(resource.id)).toBe("idle");
          expect(cacheFixture.queries.client.isFetching()).toBe(1);
        });
        expect(
          screen.getByRole("status", { name: /loading home dashboard/i }),
        ).toBeVisible();
        expect(
          screen.queryByRole("heading", {
            name: "Learn English with books and podcasts",
          }),
        ).not.toBeInTheDocument();
        act(() => publication.resolve());
        await waitFor(() =>
          expect(
            screen.queryByRole("status", { name: /loading home dashboard/i }),
          ).toBeNull(),
        );
        if (knownEmpty) {
          expect(screen.getByRole("button", { name: "Book One" })).toBe(book);
        } else {
          expect(
            await screen.findByRole("button", { name: /Continue book/ }),
          ).toBeVisible();
        }
      } finally {
        publication.resolve();
      }
    },
  );

  it("keeps the restored preview batch when startup validation resamples unchanged inventory", async () => {
    const cached = sourceSummaryWithReadingPreviews();
    cached.collections.reading.count = 262;
    const template = cached.collections.reading.previews[0];
    cached.collections.reading.previews = Array.from(
      { length: 12 },
      (_, index) => ({
        ...template,
        id: `epub:${index}:cached-book`,
        item_id: `cached-book-${index}`,
        title: index === 0 ? "Book One" : `Saved Book ${index}`,
      }),
    );
    navMocks.getSourceSummary.mockResolvedValue(cached);
    await warmSummary(8 * 60 * 60_000);

    const pending = createDeferred<typeof cached>();
    navMocks.getSourceSummary.mockReturnValue(pending.promise);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    const firstBook = await screen.findByRole("button", { name: "Book One" });
    const refreshed = sourceSummaryWithReadingPreviews();
    refreshed.collections.reading.count = 262;
    refreshed.collections.reading.previews =
      cached.collections.reading.previews.map((item) => ({
        ...item,
        id: `new:${item.id}`,
        item_id: `new-${item.item_id}`,
        title: `New ${item.title}`,
      }));

    await act(async () => pending.resolve(refreshed));
    await waitFor(() =>
      expect(cacheFixture.queries.client.isFetching()).toBe(0),
    );
    expect(screen.queryAllByText("New Book One")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Book One" })).toBe(firstBook);

    // A deliberate refresh can rotate to the latest server sample.
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    await waitFor(() =>
      expect(screen.queryAllByText("New Book One").length).toBeGreaterThan(0),
    );
  });

  it("reserves Continue while only the eight-hour-old source summary can restore", async () => {
    // Continue expires for restoration after 15 minutes; source summaries do not.
    const pending = createDeferred<{ items: ContinueApiItem[] }>();
    navMocks.getSourceSummary.mockResolvedValue(
      sourceSummaryWithReadingPreviews(),
    );
    await warmSummary(8 * 60 * 60_000);
    navMocks.getContinueItems.mockReturnValue(pending.promise);
    navMocks.getSourceSummary.mockReturnValue(new Promise(() => undefined));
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
    expect(
      await screen.findByRole("heading", { name: "Continue learning" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("status", { name: /loading home dashboard/i }),
    ).toBeNull();
  });

  it("keeps the admitted empty Home when a background refresh fails", async () => {
    localStorage.setItem(
      "home-setup-v1:https%3A%2F%2Fdashboard.test:account-a",
      "dismissed",
    );
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockResolvedValue(emptySourceSummary());
    await warmContinue(60_000);
    const pending = createDeferred<{ items: ContinueApiItem[] }>();
    navMocks.getContinueItems.mockClear().mockReturnValue(pending.promise);
    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    await waitFor(() => expect(navMocks.getContinueItems).toHaveBeenCalled());
    const guide = await screen.findByRole("button", { name: "Setup guide" });
    await act(async () => {
      pending.reject(new CacheReadError("unavailable"));
    });
    expect(guide).toBeVisible();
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
      await screen.findByRole("status", { name: /loading home dashboard/i }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Home" })).toBeNull();
    expect(screen.getByRole("button", { name: "Book One" })).toBe(source);
    await act(async () => retry.resolve({ items: [] }));
    await waitFor(() =>
      expect(
        screen.queryByRole("status", { name: /loading home dashboard/i }),
      ).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Book One" })).toBe(source);
  });

  it("keeps admitted sources past cache age while refresh is pending", async () => {
    vi.useFakeTimers();
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const cached = projectNavigationSummary(sourceSummaryWithReadingPreviews());
    const pending = createDeferred<NavigationSummary>();
    navMocks.getSourceSummary.mockResolvedValue(cached);
    await warmSummary(CLIENT_CACHE_LIMITS.domains.navigation.displayMs - 1000);
    navMocks.getSourceSummary.mockReturnValue(pending.promise);
    const view = render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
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
    navMocks.getContinueItems.mockResolvedValue({ items: [item] });
    await warmContinue(
      CLIENT_CACHE_LIMITS.domains["user-state-preview"].displayMs - 1000,
    );
    navMocks.getContinueItems.mockClear().mockReturnValue(pending.promise);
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
      business.runtime.setAvailable(false);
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
        business.runtime.setAvailable(true);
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
        await business.runtime
          .synchronize(
            snapshotLocalResource(
              "navigation",
              navigationContinueResource(authFetch, { locale: "en-US" }),
            ),
            true,
          )
          .catch(() => undefined);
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

    expect(navMocks.navigate).toHaveBeenCalledWith("/library");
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

    await screen.findByRole("button", { name: /open books/i });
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
      name: /scroll books right/i,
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

    await screen.findByRole("button", { name: /open books/i });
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
      screen.getByRole("button", { name: /scroll books right/i }),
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

    await screen.findByRole("button", { name: /open books/i });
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
      screen.getByRole("button", { name: /scroll books right/i }),
    );

    expect(screen.queryByRole("button", { name: /enter books/i })).toBeNull();
    expect(
      screen.getByRole("button", { name: /scroll books right/i }),
    ).toBeVisible();

    Object.defineProperty(rail, "scrollLeft", {
      configurable: true,
      value: 700,
    });
    fireEvent.scroll(rail);

    expect(screen.getByRole("button", { name: /enter books/i })).toBeVisible();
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

    await screen.findByRole("button", { name: /open books/i });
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
      name: /enter books/i,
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

    expect(navMocks.navigate).toHaveBeenCalledWith("/library");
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

    await screen.findByRole("button", { name: /open books/i });
    const rail = screen.getByTestId("collection-strip-rail-reading");

    expect(rail.className).toContain("touch-auto");
    expect(rail.className).not.toContain("touch-pan-x");
  });
});
