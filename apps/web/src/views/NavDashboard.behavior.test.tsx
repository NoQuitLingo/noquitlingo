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

const emptySourceSummary = () => ({
  schema_version: "1.0",
  collections: {
    reading: { count: 0, previews: [] },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});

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
    expect(navMocks.getComicCatalog).not.toHaveBeenCalled();
    expect(navMocks.getPodcastFeeds).not.toHaveBeenCalled();

    const cover = container.querySelector<HTMLImageElement>(
      'img[src*="065eafb32f935ab9"]',
    );
    expect(cover).toHaveAttribute("loading", "eager");
    expect(cover).toHaveAttribute("fetchpriority", "high");
  });

  it("reloads home data before showing stale continue covers when returning home", async () => {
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

    await user.click(
      screen.getByRole("button", { name: /Reading Sources/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Reading Sources" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Home" }));

    expect(navMocks.getContinueItems).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("status", { name: /loading home dashboard/i }),
    ).toBeVisible();
    expect(
      container.querySelector<HTMLImageElement>('img[src*="stale-cover"]'),
    ).toBeNull();
    windowScrollTo.mockRestore();
  });

  it("prioritizes the first reading collection cover on direct collection load", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => ({
        schema_version: "1.0",
        collections: {
          reading:
            options?.collection === "reading"
              ? {
                  count: 1,
                  previews: [
                    {
                      id: "epub:971:065eafb32f935ab9",
                      source_type: "epub",
                      item_id: "065eafb32f935ab9",
                      title: "Atlantic March 2026",
                      subtitle: "Local EPUB Library",
                      cover_url:
                        "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=cover.jpg",
                    },
                  ],
                }
              : { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      }),
    );

    const { container } = render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Reading Sources");
    await waitFor(() => {
      expect(navMocks.getSourceSummary).toHaveBeenCalledWith({
        collection: "reading",
        previewLimit: 5000,
      });
    });
    await waitFor(() => {
      expect(
        container.querySelector<HTMLImageElement>(
          'img[src*="065eafb32f935ab9"]',
        ),
      ).not.toBeNull();
    });
    expect(navMocks.getSubscriptionShelf).not.toHaveBeenCalled();

    const cover = container.querySelector<HTMLImageElement>(
      'img[src*="065eafb32f935ab9"]',
    );
    expect(cover).not.toBeNull();
    expect(cover).toHaveAttribute("loading", "eager");
    expect(cover).toHaveAttribute("fetchpriority", "high");
  });

  it("does not request per-subscription shelf data for reading collection details", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => ({
        schema_version: "1.0",
        collections: {
          reading:
            options?.collection === "reading"
              ? {
                  count: 1,
                  previews: [
                    {
                      id: "epub:901:local-book",
                      source_type: "epub",
                      item_id: "local-book",
                      title: "Local Book",
                      subtitle: "Local EPUB Library",
                    },
                  ],
                }
              : { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      }),
    );

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await screen.findByText("Reading Sources");
    await waitFor(() => {
      expect(screen.getAllByText("Local Book").length).toBeGreaterThan(0);
    });
    expect(navMocks.getSourceSummary).toHaveBeenCalledWith({
      collection: "reading",
      previewLimit: 5000,
    });
    expect(navMocks.getSubscriptionShelf).not.toHaveBeenCalled();
    expect(navMocks.getSubscriptions).not.toHaveBeenCalled();
  });

  it("keeps collection loading visible while collection details are still loading", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const detailSummary = createDeferred<{
      schema_version: string;
      collections: Record<string, { count: number; previews: unknown[] }>;
    }>();
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => {
        if (options?.collection === "reading") {
          return detailSummary.promise;
        }
        return {
          schema_version: "1.0",
          collections: {
            reading: { count: 0, previews: [] },
            podcast: { count: 0, previews: [] },
            audiobook: { count: 0, previews: [] },
            "visual-reading": { count: 0, previews: [] },
          },
        };
      },
    );

    render(
      <MemoryRouter initialEntries={["/nav?collection=reading"]}>
        <NavDashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(navMocks.getSourceSummary).toHaveBeenCalledWith({
        collection: "reading",
        previewLimit: 5000,
      });
    });
    expect(
      screen.getByRole("status", { name: /loading reading sources/i }),
    ).toBeVisible();

    detailSummary.resolve({
      schema_version: "1.0",
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:902:065eafb32f935ab9",
              source_type: "epub",
              item_id: "065eafb32f935ab9",
              title: "Atlantic March 2026",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
    await waitFor(() => {
      expect(screen.getAllByText("Atlantic March 2026").length).toBeGreaterThan(0);
    });
  });

  it("shows collection loading instead of the home skeleton when Reading Sources opens before home critical data finishes", async () => {
    const critical = createDeferred<{ items: unknown[] }>();
    navMocks.getContinueItems.mockReturnValue(critical.promise);
    const detailSummary = createDeferred<{
      schema_version: string;
      collections: Record<string, { count: number; previews: unknown[] }>;
    }>();
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => {
        if (options?.collection === "reading") {
          return detailSummary.promise;
        }
        return {
          schema_version: "1.0",
          collections: {
            reading: { count: 0, previews: [] },
            podcast: { count: 0, previews: [] },
            audiobook: { count: 0, previews: [] },
            "visual-reading": { count: 0, previews: [] },
          },
        };
      },
    );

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
        const detailSummary = createDeferred<ReturnType<typeof emptySourceSummary>>();
        navMocks.getSourceSummary.mockImplementation(
          async (options?: { collection?: string; previewLimit?: number }) => {
            if (options?.collection === "reading") {
              return detailSummary.promise;
            }
            return emptySourceSummary();
          },
        );
      },
    },
    {
      route: "/nav?collection=audiobook",
      title: "Audiobook Sources",
      label: /loading audiobook sources/i,
      setup: () => {
        const detailSummary = createDeferred<ReturnType<typeof emptySourceSummary>>();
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
        const comicCatalog = createDeferred<{ items: unknown[] }>();
        navMocks.getComicCatalog.mockReturnValue(comicCatalog.promise);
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

  it("switches from the home Reading Sources card to source-card loading", async () => {
    const user = userEvent.setup();
    const windowScrollTo = vi
      .spyOn(window, "scrollTo")
      .mockImplementation(() => undefined);
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const detailSummary = createDeferred<{
      schema_version: string;
      collections: Record<string, { count: number; previews: unknown[] }>;
    }>();
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => {
        if (options?.collection === "reading") {
          return detailSummary.promise;
        }
        return {
          schema_version: "1.0",
          collections: {
            reading: { count: 1, previews: [] },
            podcast: { count: 0, previews: [] },
            audiobook: { count: 0, previews: [] },
            "visual-reading": { count: 0, previews: [] },
          },
        };
      },
    );

    render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", { name: /Reading Sources/i }),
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

  it("shows source loading state for direct source links until collection details are available", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    const detailSummary = createDeferred<{
      schema_version: string;
      collections: Record<string, { count: number; previews: unknown[] }>;
    }>();
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => {
        if (options?.collection === "reading") {
          return detailSummary.promise;
        }
        return {
          schema_version: "1.0",
          collections: {
            reading: { count: 0, previews: [] },
            podcast: { count: 0, previews: [] },
            audiobook: { count: 0, previews: [] },
            "visual-reading": { count: 0, previews: [] },
          },
        };
      },
    );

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
      expect(navMocks.getSourceSummary).toHaveBeenCalledWith({
        collection: "reading",
        previewLimit: 5000,
      });
    });
    expect(
      screen.getByRole("status", { name: /loading reading sources/i }),
    ).toBeVisible();

    detailSummary.resolve({
      schema_version: "1.0",
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:902:065eafb32f935ab9",
              source_type: "epub",
              item_id: "065eafb32f935ab9",
              title: "Atlantic March 2026",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
    expect(await screen.findByText("Study Modes")).toBeVisible();
  });

  it("shows a source problem instead of study modes when EPUB detail loading fails", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => ({
        schema_version: "1.0",
        collections: {
          reading:
            options?.collection === "reading"
              ? {
                  count: 1,
                  previews: [
                    {
                      id: "epub:902:local-book-drm",
                      source_type: "epub",
                      item_id: "local-book-drm",
                      title: "DRM Book",
                      subtitle: "Local EPUB Library",
                    },
                  ],
                }
              : { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      }),
    );
    navMocks.getEpubUnitsWithStatus.mockRejectedValue(
      new Error("Local book conversion failed"),
    );

    render(
      <MemoryRouter
        initialEntries={["/nav?collection=reading&source=epub:902:local-book-drm"]}
      >
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Source unavailable")).toBeVisible();
    expect(screen.getAllByText("Local book conversion failed").length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("Immersive Reading")).not.toBeInTheDocument();
  });

  it("does not request EPUB unit status for a known problem source", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => ({
        schema_version: "1.0",
        collections: {
          reading:
            options?.collection === "reading"
              ? {
                  count: 1,
                  previews: [
                    {
                      id: "epub:902:local-book-drm",
                      source_type: "epub",
                      item_id: "local-book-drm",
                      title: "DRM Book",
                      subtitle: "Local EPUB Library",
                      summary:
                        "AZW3 conversion failed. Import a DRM-free EPUB instead.",
                      stat: "Conversion failed",
                      is_problem: true,
                      problem_label: "Conversion failed",
                      problem_detail:
                        "AZW3 conversion failed. Import a DRM-free EPUB instead.",
                    },
                  ],
                }
              : { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      }),
    );

    render(
      <MemoryRouter
        initialEntries={["/nav?collection=reading&source=epub:902:local-book-drm"]}
      >
        <NavDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Source unavailable")).toBeVisible();
    expect(navMocks.getEpubUnitsWithStatus).not.toHaveBeenCalled();
  });

  it("prioritizes the active source cover on direct source load", async () => {
    navMocks.getContinueItems.mockResolvedValue({ items: [] });
    navMocks.getSourceSummary.mockImplementation(
      async (options?: { collection?: string; previewLimit?: number }) => ({
        schema_version: "1.0",
        collections: {
          reading:
            options?.collection === "reading"
              ? {
                  count: 1,
                  previews: [
                    {
                      id: "epub:903:065eafb32f935ab9",
                      source_type: "epub",
                      item_id: "065eafb32f935ab9",
                      title: "Atlantic March 2026",
                      cover_url:
                        "/api/content/asset?source_id=epub%3A065eafb32f935ab9%3A0&path=cover.jpg",
                    },
                  ],
                }
              : { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      }),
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
    expect(navMocks.getSubscriptionShelf).not.toHaveBeenCalled();

    const cover = container.querySelector<HTMLImageElement>(
      'img[src*="065eafb32f935ab9"]',
    );
    expect(cover).toHaveAttribute("loading", "eager");
    expect(cover).toHaveAttribute("fetchpriority", "high");
  });
});
