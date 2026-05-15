import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import NavDashboard from "./NavDashboard";

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

const navMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  createSubscription: vi.fn(),
  subscribeToPodcast: vi.fn(),
  subscribeContentProgressChanged: vi.fn(),
  getSubscriptions: vi.fn(),
  getDownloads: vi.fn(),
  getEpubCatalog: vi.fn(),
  getComicCatalog: vi.fn(),
  getContinueItems: vi.fn(),
  getPracticeToday: vi.fn(),
  getSourceSummary: vi.fn(),
  getDiscoverSources: vi.fn(),
  getPodcastFeeds: vi.fn(),
  getSubscriptionShelf: vi.fn(),
  getEpubUnitsWithStatus: vi.fn(),
  preloadPodcastRoute: vi.fn(),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => navMocks.navigate,
  };
});

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    sourcesApi: {
      ...actual.sourcesApi,
      createSubscription: navMocks.createSubscription,
    },
  };
});

vi.mock("@lumoralingo/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/shared")>();
  return {
    ...actual,
    pickRandomPreviewSources: <T,>(items: T[], count: number) =>
      items.slice(0, count),
    subscribeContentProgressChanged: navMocks.subscribeContentProgressChanged,
  };
});

vi.mock("../api/navDashboard", () => ({
  getSubscriptions: navMocks.getSubscriptions,
  getDownloads: navMocks.getDownloads,
  getEpubCatalog: navMocks.getEpubCatalog,
  getComicCatalog: navMocks.getComicCatalog,
  getContinueItems: navMocks.getContinueItems,
  getPracticeToday: navMocks.getPracticeToday,
  getSourceSummary: navMocks.getSourceSummary,
  getDiscoverSources: navMocks.getDiscoverSources,
  getPodcastFeeds: navMocks.getPodcastFeeds,
  getSubscriptionShelf: navMocks.getSubscriptionShelf,
  getEpubUnitsWithStatus: navMocks.getEpubUnitsWithStatus,
}));

vi.mock("../api/podcast", () => ({
  subscribeToPodcast: navMocks.subscribeToPodcast,
}));

vi.mock("../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));

vi.mock("./navDashboard/podcastRoutePreload", () => ({
  preloadPodcastRoute: navMocks.preloadPodcastRoute,
}));

describe("NavDashboard behavior", () => {
  beforeEach(() => {
    navMocks.navigate.mockReset();
    navMocks.createSubscription.mockReset();
    navMocks.subscribeToPodcast.mockReset();
    navMocks.subscribeContentProgressChanged.mockReset();
    navMocks.getSubscriptions.mockReset();
    navMocks.getDownloads.mockReset();
    navMocks.getEpubCatalog.mockReset();
    navMocks.getComicCatalog.mockReset();
    navMocks.getContinueItems.mockReset();
    navMocks.getPracticeToday.mockReset();
    navMocks.getSourceSummary.mockReset();
    navMocks.getDiscoverSources.mockReset();
    navMocks.getPodcastFeeds.mockReset();
    navMocks.getSubscriptionShelf.mockReset();
    navMocks.getEpubUnitsWithStatus.mockReset();
    navMocks.preloadPodcastRoute.mockReset();

    navMocks.subscribeContentProgressChanged.mockReturnValue(() => undefined);
    navMocks.preloadPodcastRoute.mockResolvedValue(undefined);
    navMocks.getSubscriptions.mockResolvedValue({ items: [] });
    navMocks.getDownloads.mockResolvedValue({ items: [] });
    navMocks.getEpubCatalog.mockResolvedValue({ items: [] });
    navMocks.getComicCatalog.mockResolvedValue({ items: [] });
    navMocks.getDiscoverSources.mockResolvedValue({ items: [] });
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
    navMocks.getSubscriptionShelf.mockResolvedValue({ items: [] });
    navMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
    navMocks.getContinueItems.mockResolvedValue({
      items: [
        {
          id: "continue-reading",
          source_type: "epub",
          content_id: "time-machine",
          source_id: "epub:time-machine:0",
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
        feedback_language: "mixed",
        difficulty_preference: "auto",
        reflection_prompt_enabled: true,
        skeleton_hints_enabled: true,
      },
      active_session: null,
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

    expect(await screen.findByText("Continue Learning")).toBeVisible();
    expect(screen.getByText("Pick up where you left off.")).toBeInTheDocument();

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

  it("opens practice from the Today Practice card", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Today Practice")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: /start today's sentence/i }),
    );

    expect(navMocks.navigate).toHaveBeenCalledWith("/practice");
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

  it("prioritizes the first reading collection cover on direct collection load", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSubscriptions.mockResolvedValue({
      items: [
        {
          subscription_id: 971,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
      ],
    });
    navMocks.getSubscriptionShelf.mockImplementation(
      async (_subscriptionId: number, options?: { includeCover?: boolean }) => ({
        items: [
          {
            item_db_id: 101,
            item_id: "065eafb32f935ab9",
            title: "Atlantic March 2026",
            cover_url:
              options?.includeCover === true
                ? "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=cover.jpg"
                : null,
            mode_capabilities: {
              reading: "native",
              sentence_study: "derivable",
            },
          },
        ],
      }),
    );

    const { container } = render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Reading Sources");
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

  it("does not request shelf data for visual-reading subscriptions", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSubscriptions.mockResolvedValue({
      items: [
        {
          subscription_id: 901,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
        {
          subscription_id: 999,
          source_id: "builtin:visual-reading:local",
          source_type: "visual-reading",
          title: "Local Comic Library",
        },
      ],
    });
    navMocks.getSubscriptionShelf.mockResolvedValue({ items: [] });

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Reading Sources");
    await waitFor(() => {
      expect(navMocks.getSubscriptionShelf).toHaveBeenCalled();
    });
    expect(
      navMocks.getSubscriptionShelf.mock.calls.map((call) => call[0]),
    ).toEqual(expect.arrayContaining([901]));
    expect(
      navMocks.getSubscriptionShelf.mock.calls.some((call) => call[0] === 999),
    ).toBe(false);
  });

  it("keeps collection loading visible while lazy shelves are still loading", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSubscriptions.mockResolvedValue({
      items: [
        {
          subscription_id: 902,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
      ],
    });
    const shelf = createDeferred<{
      items: Array<{
        item_db_id: number;
        item_id: string;
        title: string;
        mode_capabilities: Record<string, string>;
      }>;
    }>();
    navMocks.getSubscriptionShelf.mockReturnValue(shelf.promise);

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(navMocks.getSubscriptionShelf).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("status", { name: /loading source collections/i }),
    ).toBeVisible();

    shelf.resolve({
      items: [
        {
          item_db_id: 101,
          item_id: "065eafb32f935ab9",
          title: "Atlantic March 2026",
          mode_capabilities: {
            reading: "native",
            sentence_study: "derivable",
          },
        },
      ],
    });
    await waitFor(() => {
      expect(screen.getAllByText("Atlantic March 2026").length).toBeGreaterThan(0);
    });
  });

  it("shows source loading state for direct source links until the source card is available", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSubscriptions.mockResolvedValue({
      items: [
        {
          subscription_id: 903,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
      ],
    });
    const shelf = createDeferred<{
      items: Array<{
        item_db_id: number;
        item_id: string;
        title: string;
        mode_capabilities: Record<string, string>;
      }>;
    }>();
    navMocks.getSubscriptionShelf.mockReturnValue(shelf.promise);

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
      expect(navMocks.getSubscriptionShelf).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("status", { name: /loading source collections/i }),
    ).toBeVisible();

    shelf.resolve({
      items: [
        {
          item_db_id: 101,
          item_id: "065eafb32f935ab9",
          title: "Atlantic March 2026",
          mode_capabilities: {
            reading: "native",
            sentence_study: "derivable",
          },
        },
      ],
    });
    expect(await screen.findByText("Study Modes")).toBeVisible();
  });

  it("prioritizes the active source cover on direct source load", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSubscriptions.mockResolvedValue({
      items: [
        {
          subscription_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
        },
      ],
    });
    navMocks.getSubscriptionShelf.mockResolvedValue({
      items: [
        {
          item_db_id: 101,
          item_id: "065eafb32f935ab9",
          title: "Atlantic March 2026",
          cover_url:
            "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=cover.jpg",
          mode_capabilities: {
            reading: "native",
            sentence_study: "derivable",
          },
        },
      ],
    });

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
