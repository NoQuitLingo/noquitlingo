// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { QueryClient } from "@tanstack/react-query";
import { createI18nRuntime } from "@lumoralingo/i18n";
import { I18nProvider } from "@lumoralingo/i18n/react";

const mocks = vi.hoisted(() => ({
  listAudiobooks: vi.fn(),
  localCatalog: vi.fn(),
  cache: null as unknown as ClientReadCache,
  client: null as unknown as QueryClient,
  openFilePicker: vi.fn(),
  openFolderPicker: vi.fn(),
  listDownloads: vi.fn(async () => []),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.client,
}));
vi.mock("../../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/auth")>()),
  authFetch: async () => {
    const items = await mocks.listAudiobooks();
    return Response.json({ items, total: items.length, limit: 200, offset: 0 });
  },
}));
vi.mock("../../api/audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend: async () => false,
}));

vi.mock("../../utils/audiobookDownloads", () => ({
  listAudiobookDownloads: mocks.listDownloads,
  subscribeAudiobookDownloads: () => () => undefined,
}));

vi.mock("../../features/content-upload/ContentUploadExperience", () => ({
  useOptionalWebContentUploads: () => ({
    openFilePicker: mocks.openFilePicker,
    openFolderPicker: mocks.openFolderPicker,
    canSelectFolders: true,
  }),
}));

vi.mock("../../api/audiobook", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/audiobook")>();
  return {
    ...actual,
    listDesktopLocalAudiobooks: mocks.localCatalog,
  };
});

import AudiobookLibraryPage from "./AudiobookLibraryView";
import { ToastProvider } from "../../components/ui/Toast";
const AudiobookLibraryView = () => (
  <ToastProvider>
    <AudiobookLibraryPage />
  </ToastProvider>
);

function LocationProbe() {
  const location = useLocation();
  return (
    <output aria-label="current location">{`${location.pathname}${location.search}`}</output>
  );
}

describe("AudiobookLibraryView card actions", () => {
  afterEach(() => {
    cleanup();
    mocks.client.clear();
    mocks.cache.dispose();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope("alice");
    mocks.client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mocks.localCatalog.mockResolvedValue(null);
    mocks.listAudiobooks.mockResolvedValue([
      {
        id: "alice",
        title: "Alice's Adventures",
        author: "Lewis Carroll",
        track_count: 3,
        transcript_status: "completed",
        catalog_key: "remote:alice",
        availability: ["remote"],
        origin: "remote",
      },
    ]);
  });

  it.each([
    { locale: "en-US", label: "Back", home: "Home" },
    { locale: "zh-CN", label: "返回", home: "首页" },
  ] as const)(
    "labels history navigation as $label in $locale and returns to the previous shelf",
    async ({ locale, label, home }) => {
      vi.spyOn(window.history, "state", "get").mockReturnValue({ idx: 2 });
      const runtime = await createI18nRuntime({ locale });
      const shelf = "/sources?collection=audiobook";
      render(
        <I18nProvider runtime={runtime}>
          <MemoryRouter initialEntries={["/nav", shelf, "/audiobook"]}>
            <AudiobookLibraryView />
            <LocationProbe />
          </MemoryRouter>
        </I18nProvider>,
      );

      const backButton = await screen.findByRole("button", { name: label });
      expect(screen.queryByRole("button", { name: home })).toBeNull();
      fireEvent.click(backButton);
      expect(screen.getByLabelText("current location").textContent).toBe(shelf);
    },
  );

  it("keeps the Home fallback when Back has no previous history entry", async () => {
    vi.spyOn(window.history, "state", "get").mockReturnValue({ idx: 0 });
    vi.spyOn(window.history, "length", "get").mockReturnValue(1);
    render(
      <MemoryRouter initialEntries={["/audiobook"]}>
        <AudiobookLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("current location").textContent).toBe("/nav");
  });

  it("opens the shared upload pickers from the audiobook library", async () => {
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add file" }));
    fireEvent.click(screen.getByRole("button", { name: "Add folder" }));

    expect(mocks.openFilePicker).toHaveBeenCalledOnce();
    expect(mocks.openFolderPicker).toHaveBeenCalledOnce();
  });

  it("keeps the primary card action and desktop controls as sibling buttons", async () => {
    const { container } = render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    const openButton = await screen.findByRole("button", {
      name: "Open Remote server audiobook Alice's Adventures",
    });
    const favoriteButton = screen.getByRole("button", {
      name: "Add Alice's Adventures to favorites",
    });
    const playButton = screen.getByRole("button", {
      name: "Play Remote server audiobook Alice's Adventures",
    });

    expect(container.querySelector("button button")).toBeNull();
    expect(openButton.contains(favoriteButton)).toBe(false);
    expect(openButton.contains(playButton)).toBe(false);

    fireEvent.click(favoriteButton);
    expect(
      screen.getByRole("button", {
        name: "Remove Alice's Adventures from favorites",
      }),
    ).not.toBeNull();
  });

  it("shows safe recovery guidance and retries a failed library request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.listAudiobooks
      .mockRejectedValueOnce(
        new Error(
          "GET https://private.example/library failed with token=secret",
        ),
      )
      .mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Audiobooks unavailable" }),
    ).not.toBeNull();
    expect(
      screen.getByText("We couldn't load your audiobooks. Try again."),
    ).not.toBeNull();
    expect(screen.queryByText(/private\.example|token=secret/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(mocks.listAudiobooks).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole("heading", { name: "No audiobooks yet" }),
    ).not.toBeNull();
  });

  it("shows colliding local and remote books and retains the selected origin", async () => {
    mocks.localCatalog.mockResolvedValue({
      sharesActiveBackend: false,
      items: [
        {
          id: "same-id",
          title: "Device edition",
          catalog_key: "local:same-id",
          availability: ["local"],
          origin: "local",
        },
      ],
    });
    mocks.listAudiobooks.mockResolvedValue([
      {
        id: "same-id",
        title: "Cloud edition",
        catalog_key: "remote:same-id",
        availability: ["remote"],
        origin: "remote",
      },
    ]);

    render(
      <MemoryRouter>
        <AudiobookLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("button", {
        name: "Open This computer audiobook Device edition",
      }),
    ).not.toBeNull();
    expect(
      await screen.findByRole("button", {
        name: "Open Remote server audiobook Cloud edition",
      }),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Open This computer audiobook Device edition",
      }),
    );
    expect(screen.getByLabelText("current location").textContent).toBe(
      "/audiobook/same-id?origin=local",
    );
  });
});
