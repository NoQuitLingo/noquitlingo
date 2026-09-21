// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  downloadsSupported: true,
  getBookDetails: vi.fn(),
  getProgress: vi.fn(),
  listDownloads: vi.fn(),
  downloadChapter: vi.fn(),
  removeDownload: vi.fn(),
  removeBook: vi.fn(),
  subscribeDownloads: vi.fn(() => () => undefined),
}));

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    authService: actual.authService,
    audiobookApi: {
      ...actual.audiobookApi,
      getBookDetails: mocks.getBookDetails,
    },
  };
});

vi.mock("../../api/audiobook", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/audiobook")>();
  return {
    ...actual,
    getAudiobookBookDetails: mocks.getBookDetails,
    getAudiobookProgress: mocks.getProgress,
    saveAudiobookProgress: vi.fn(),
  };
});

vi.mock("../../utils/audiobookDownloads", () => ({
  supportsAudiobookDownloads: () => mocks.downloadsSupported,
  listAudiobookDownloads: mocks.listDownloads,
  subscribeAudiobookDownloads: mocks.subscribeDownloads,
  getAudiobookDownload: vi.fn().mockResolvedValue(null),
  getAudiobookOfflinePlaybackUrl: vi.fn(),
  downloadAudiobookChapter: mocks.downloadChapter,
  removeAudiobookDownload: mocks.removeDownload,
  removeAudiobookBookDownloads: mocks.removeBook,
}));

vi.mock("../../utils/actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
}));

import AudiobookBookDetailsView from "./AudiobookBookDetailsView";
import { ToastProvider } from "../../components/ui/Toast";
import { AudiobookPlaybackProvider } from "../../context/AudiobookPlaybackContext";
import { navigateBackOr } from "../../utils/navigation";

const book = {
  id: "rss-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  source_kind: "rss" as const,
  title: "The Adventures of Huckleberry Finn",
  author: "Mark Twain",
  description: "A river journey.",
  cover_image_url: null,
  language: "en",
  provenance_label: "Loyal Books · RSS",
  subscribed: true,
  feed_id: 7,
  chapters: [
    {
      track_index: 0,
      track_id: "atrk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      display_order: 0,
      title: "Chapter 01",
      duration_seconds: 654,
      published_at: null,
      availability: "available" as const,
      file_size_bytes: 100,
      mime_type: "audio/mpeg",
      media_revision: "a".repeat(64),
      transcript_status: "missing" as const,
      transcript_job_id: null,
      transcript_error_code: null,
      transcript_retryable: true,
      progress: null,
    },
  ],
};

function LocationProbe() {
  const location = useLocation();
  return (
    <output aria-label="current location">{`${location.pathname}${location.search}`}</output>
  );
}

function LibraryBackProbe() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigateBackOr(navigate)}>
      Back from audiobook library
    </button>
  );
}

function renderView(origin = "remote", initialEntries?: string[]) {
  const detailsPath = `/audiobook/${book.id}?origin=${origin}`;
  const entries = initialEntries ?? [detailsPath];
  return render(
    <ToastProvider>
      <AudiobookPlaybackProvider>
        <MemoryRouter
          initialEntries={entries}
          initialIndex={entries.length - 1}
        >
          <Routes>
            <Route path="/audiobook" element={<LibraryBackProbe />} />
            <Route
              path="/audiobook/:bookId"
              element={<AudiobookBookDetailsView />}
            />
            <Route path="/nav" element={<p>Home</p>} />
          </Routes>
          <LocationProbe />
        </MemoryRouter>
      </AudiobookPlaybackProvider>
    </ToastProvider>,
  );
}

describe("AudiobookBookDetailsView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.downloadsSupported = true;
    mocks.getBookDetails.mockResolvedValue(book);
    mocks.getProgress.mockResolvedValue(null);
    mocks.listDownloads.mockResolvedValue([]);
    mocks.downloadChapter.mockResolvedValue({});
  });

  afterEach(() => cleanup());

  it("returns through the existing library entry without creating a back loop", async () => {
    const historyState = vi
      .spyOn(window.history, "state", "get")
      .mockReturnValue({ idx: 2 });
    renderView("remote", [
      "/nav",
      "/audiobook",
      `/audiobook/${book.id}?origin=remote`,
    ]);

    fireEvent.click(
      await screen.findByRole("button", { name: "Back to audiobooks" }),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("current location").textContent).toBe(
        "/audiobook",
      );
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Back from audiobook library" }),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("current location").textContent).toBe(
        "/nav",
      );
    });
    historyState.mockRestore();
  });

  it("keeps Desktop subscription, play, and download actions in one stable toolbar", async () => {
    renderView();

    expect(
      await screen.findAllByRole("heading", {
        name: "The Adventures of Huckleberry Finn",
      }),
    ).toHaveLength(2);
    const toolbar = screen.getByTestId("audiobook-book-actions");
    expect(
      within(toolbar).getByRole("button", { name: "Unsubscribe" }),
    ).toBeTruthy();
    expect(
      within(toolbar).getByRole("button", { name: "Play audiobook" }),
    ).toBeTruthy();
    expect(
      within(toolbar).getByRole("button", { name: "Download book" }),
    ).toBeTruthy();
  });

  it("keeps browser streaming and study without download controls", async () => {
    mocks.downloadsSupported = false;
    renderView();
    expect(
      await screen.findByRole("button", { name: "Play audiobook" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download book" })).toBeNull();
    expect(screen.getByRole("button", { name: "Unsubscribe" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Chapters" })[0]);
    expect(
      screen.getByRole("button", { name: "Generate transcript" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Download Chapter 01" }),
    ).toBeNull();
    expect(screen.queryByText(/not downloaded/i)).toBeNull();
    expect(mocks.listDownloads).not.toHaveBeenCalled();
  });

  it("keeps explicit local selection out of the remote download fallback", async () => {
    mocks.getBookDetails.mockRejectedValueOnce(new Error("Local copy missing"));
    mocks.listDownloads.mockResolvedValue([
      { parentId: book.id, resourceId: "cloud-copy" },
    ]);
    renderView("local");
    await waitFor(() =>
      expect(mocks.getBookDetails).toHaveBeenCalledWith(book.id, "local"),
    );
    expect(mocks.listDownloads).not.toHaveBeenCalled();
  });

  it("owns per-chapter download and transcript actions in the Chapters panel", async () => {
    renderView();
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Chapters" }))[0],
    );

    expect(screen.getByRole("dialog", { name: "Chapters" })).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Download Chapter 01" }),
    );
    await waitFor(() => expect(mocks.downloadChapter).toHaveBeenCalledOnce());
    expect(
      screen.getByRole("button", { name: "Generate transcript" }),
    ).not.toBeNull();
  });

  it("retains offline book, cover, and transcript metadata when the subscription API is unavailable", async () => {
    mocks.getBookDetails.mockRejectedValueOnce(new Error("offline"));
    mocks.listDownloads.mockResolvedValue([
      {
        schema: 1,
        ownerScope: "backend/account-a",
        sourceType: "audiobook",
        resourceId: book.chapters[0].track_id,
        parentId: book.id,
        title: "Chapter 01",
        parentTitle: book.title,
        creator: book.author,
        language: "en",
        artworkStorageRef: "blob:https://localhost/retained-cover",
        storageRef: "lumoralingo-audiobook://download/owner/track",
        mediaRevision: "b".repeat(64),
        sourceRevision: "a".repeat(64),
        byteSize: 100,
        contentType: "audio/mpeg",
        chapterIndex: 0,
        chapterCount: 1,
        transcriptRevision: "transcript-v1",
        transcript: [{ startTime: 0, endTime: 1, text: "River" }],
        subscribed: false,
        completedAt: Date.now(),
      },
    ]);

    const rendered = renderView();

    expect(
      await screen.findAllByRole("heading", { name: book.title }),
    ).toHaveLength(2);
    expect(screen.queryByText("Audiobook unavailable")).toBeNull();
    await waitFor(() => {
      expect(
        rendered.container.querySelector("img")?.getAttribute("src"),
      ).toContain("blob:https://localhost/retained-cover");
    });

    fireEvent.click(screen.getAllByRole("button", { name: "Chapters" })[0]);
    expect(
      screen.getByRole("button", { name: "Enter intensive listening" }),
    ).toBeTruthy();
  });
});
