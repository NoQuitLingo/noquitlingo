import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, audiobookApi } from "@lumoralingo/api";
import { useAudiobookTranscriptChoices } from "@lumoralingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { AudiobookTranscriptPicker } from "./AudiobookTranscriptPicker";

let cache: ClientReadCache;
const refreshed = vi.fn(async () => {});
const item = {
  publication_id: "opaque-hidden",
  transcript_revision: "hidden-revision",
  language: "und",
  segment_count: 0,
  created_at: "2026-09-10T12:00:00Z",
};
const page = {
  book_id: "book",
  track_id: "track",
  source_revision: "source",
  selected_publication_id: null,
  default_publication_id: item.publication_id,
  items: [item],
  next_cursor: null,
};
function View() {
  const model = useAudiobookTranscriptChoices({
    cache,
    bookId: "book",
    trackId: "track",
    enabled: true,
    onSelected: refreshed,
  });
  return <AudiobookTranscriptPicker model={model} />;
}
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account");
  refreshed.mockClear();
});
afterEach(() => {
  cache.dispose();
  vi.restoreAllMocks();
});

it("opens explicitly, labels default/empty text, and selects with a private null basis", async () => {
  const list = vi
    .spyOn(audiobookApi, "listTranscriptChoices")
    .mockResolvedValue(page);
  const select = vi.spyOn(audiobookApi, "selectTranscript").mockResolvedValue({
    book_id: "book",
    track_id: "track",
    source_revision: "source",
    selected: item,
  });
  render(<View />);
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Choose transcript" }));
  expect(
    await screen.findByRole("dialog", { name: "Choose transcript" }),
  ).toBeTruthy();
  const row = await screen.findByTestId(
    "audiobook-transcript-choice-opaque-hidden",
  );
  expect(row.textContent).toContain("Segments: 0");
  expect(row.textContent).toContain("Imported default");
  expect(row.textContent).not.toMatch(/opaque-hidden|hidden-revision/);
  fireEvent.click(row);
  await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
  expect(select.mock.calls[0][2].expected_publication_id).toBeNull();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("offers fresh-list Retry after conflict, handles empty state, and restores close focus", async () => {
  const list = vi
    .spyOn(audiobookApi, "listTranscriptChoices")
    .mockResolvedValue({
      ...page,
      selected_publication_id: item.publication_id,
    });
  const select = vi
    .spyOn(audiobookApi, "selectTranscript")
    .mockRejectedValue(new ApiError(409, "private /path"));
  render(<View />);
  const opener = screen.getByRole("button", { name: "Choose transcript" });
  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(
    await screen.findByTestId("audiobook-transcript-choice-opaque-hidden"),
  );
  expect((await screen.findByRole("alert")).textContent).toContain("changed");
  expect(screen.queryByText("private /path")).toBeNull();
  expect(refreshed).not.toHaveBeenCalled();
  list.mockResolvedValueOnce({ ...page, items: [] });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByText(
      "No transcripts are available for this chapter yet.",
    ),
  ).toBeTruthy();
  expect(select).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Next/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

it("shows bounded loading and ignores completion after closing", async () => {
  let done!: (value: typeof page) => void;
  const list = vi.spyOn(audiobookApi, "listTranscriptChoices").mockReturnValue(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  render(<View />);
  fireEvent.click(screen.getByRole("button", { name: "Choose transcript" }));
  expect(screen.getByRole("status").textContent).toBe("Loading…");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(list.mock.calls[0][2]?.signal?.aborted).toBe(true);
  await act(async () => done(page));
  expect(screen.queryByRole("dialog")).toBeNull();
});
