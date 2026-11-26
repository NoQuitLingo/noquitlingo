import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { ApiError, audiobookApi } from "@lumoralingo/api";
import { useAudiobookTranscriptChoices } from "@lumoralingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { AudiobookTranscriptPicker } from "./AudiobookTranscriptPicker";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
// Resolve the real lazy export during module setup, not inside the first
// interaction's deadline. This does not mock or warm up a rendered Modal.
void jest.requireActual<typeof import("react-native")>("react-native").Modal;
let cache: ClientReadCache;
const refreshed = jest.fn(async () => {});
const item = {
  publication_id: "opaque-hidden",
  transcript_revision: "hidden-revision",
  language: "und",
  segment_count: 6,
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
  jest.restoreAllMocks();
});

it("opens explicitly and selects an existing transcript without displaying private identifiers", async () => {
  const list = jest
    .spyOn(audiobookApi, "listTranscriptChoices")
    .mockResolvedValue(page);
  const select = jest
    .spyOn(audiobookApi, "selectTranscript")
    .mockResolvedValue({
      book_id: "book",
      track_id: "track",
      source_revision: "source",
      selected: item,
    });
  render(<View />);
  expect(list).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Choose transcript" }));
  const row = await screen.findByTestId(
    "audiobook-transcript-choice-opaque-hidden",
  );
  expect(screen.getByText("Imported default")).toBeTruthy();
  expect(screen.getByText("Segments: 6")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
  expect(screen.queryByText("opaque-hidden")).toBeNull();
  fireEvent.press(row);
  await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
  expect(select.mock.calls[0][2].expected_publication_id).toBeNull();
  await waitFor(() =>
    expect(screen.queryByText("Imported default")).toBeNull(),
  );
});

it("keeps failures separate, retries the list rather than the choice, and handles empty and close", async () => {
  const list = jest
    .spyOn(audiobookApi, "listTranscriptChoices")
    .mockResolvedValue(page);
  const select = jest
    .spyOn(audiobookApi, "selectTranscript")
    .mockRejectedValue(new ApiError(409, "private /path"));
  render(<View />);
  fireEvent.press(screen.getByRole("button", { name: "Choose transcript" }));
  fireEvent.press(
    await screen.findByTestId("audiobook-transcript-choice-opaque-hidden"),
  );
  expect(
    await screen.findByText(/This chapter or your choice changed/),
  ).toBeTruthy();
  expect(screen.queryByText("private /path")).toBeNull();
  list.mockResolvedValueOnce({ ...page, items: [] });
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByText(
      "No transcripts are available for this chapter yet.",
    ),
  ).toBeTruthy();
  expect(select).toHaveBeenCalledTimes(1);
  expect(refreshed).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(
    screen.queryByText("No transcripts are available for this chapter yet."),
  ).toBeNull();
});

it("withdraws the modal and cancels its late result after account A to B to A", async () => {
  let done!: (value: typeof page) => void;
  const list = jest
    .spyOn(audiobookApi, "listTranscriptChoices")
    .mockReturnValue(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
  render(<View />);
  fireEvent.press(screen.getByRole("button", { name: "Choose transcript" }));
  expect(screen.getByText("Loading…")).toBeTruthy();
  act(() => {
    cache.setScope("account-b");
    cache.setScope("account");
  });
  await act(async () => done(page));
  expect(list.mock.calls[0][2]?.signal?.aborted).toBe(true);
  expect(
    screen.queryByTestId("audiobook-transcript-choice-opaque-hidden"),
  ).toBeNull();
});
