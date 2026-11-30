import React from "react";
import { ActivityIndicator } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";

import { PodcastPlaylistModal } from "./PodcastPlaylistModal";
import { usePodcastPlaylistCovers } from "./usePodcastPlaylistCovers";

jest.mock("lucide-react-native", () => ({
  Check: "Check",
  ListMusic: "ListMusic",
  Plus: "Plus",
  X: "X",
}));

jest.mock("./usePodcastPlaylistCovers", () => ({
  usePodcastPlaylistCovers: jest.fn(() => ({
    test: ["https://media.test/playlist-cover.jpg"],
  })),
}));

jest.mock("./PodcastArtworkImage", () => {
  const { View } = jest.requireActual("react-native");
  return {
    PodcastArtworkImage: ({ testID }: { testID?: string }) => (
      <View testID={testID} />
    ),
  };
});

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }),
}));

type ModalProps = React.ComponentProps<typeof PodcastPlaylistModal>;
type Playlist = ModalProps["playlists"][number];

const makePlaylist = (overrides: Partial<Playlist> = {}): Playlist => ({
  id: "commute",
  name: "Commute Practice",
  createdAt: "2026-04-28T00:00:00.000Z",
  updatedAt: "2026-04-28T00:00:00.000Z",
  items: [],
  ...overrides,
});

const makeProps = (overrides: Partial<ModalProps> = {}): ModalProps => ({
  visible: true,
  episodeId: 42,
  playlists: [],
  onClose: jest.fn(),
  onCreatePlaylist: jest.fn(async () => false),
  onSelectPlaylist: jest.fn(),
  ...overrides,
});

describe("PodcastPlaylistModal under Jest", () => {
  afterEach(() => jest.useRealTimers());
  it("defers an unopened chooser but retains its body through close and reopen", () => {
    jest.useFakeTimers();
    jest.mocked(usePodcastPlaylistCovers).mockClear();
    const props = makeProps({ visible: false, playlists: [makePlaylist()] });
    const view = render(<PodcastPlaylistModal {...props} />);
    expect(usePodcastPlaylistCovers).not.toHaveBeenCalled();
    view.rerender(<PodcastPlaylistModal {...props} visible />);
    fireEvent.changeText(screen.getByTestId("playlist-name-input"), "Draft");
    view.rerender(<PodcastPlaylistModal {...props} />);
    // The retained body observes the closing state; motion tests separately own
    // native settling (the Reanimated mock completes that animation instantly).
    expect(usePodcastPlaylistCovers).toHaveBeenLastCalledWith(
      props.playlists,
      "disabled",
    );
    view.rerender(<PodcastPlaylistModal {...props} visible />);
    expect(screen.getByTestId("playlist-name-input").props.value).toBe("");
    fireEvent.press(screen.getByTestId("playlist-option-commute"));
    expect(props.onSelectPlaylist).toHaveBeenCalledWith("commute", true);
  });
  it("keeps the first-playlist draft until Create and Add succeeds", async () => {
    jest.useFakeTimers();
    const pendingCreate = Promise.withResolvers<boolean>();
    const onCreatePlaylist = jest
      .fn(async () => false)
      .mockReturnValueOnce(pendingCreate.promise)
      .mockResolvedValueOnce(true);
    const props = makeProps({ onCreatePlaylist });
    const view = render(<PodcastPlaylistModal {...props} />);
    const input = () => screen.getByLabelText("Playlist name");
    const pressCreate = () =>
      fireEvent.press(
        screen.getByRole("button", { name: /^create and add$/i }),
      );

    expect(screen.getByText("Create your first playlist")).toBeVisible();
    expect(
      screen.getByText("This episode will be added automatically."),
    ).toBeVisible();
    expect(screen.queryByText("Start with this episode")).toBeNull();
    expect(screen.queryByText(/leaving the player/)).toBeNull();

    const draft = "  Commute Practice  ";
    fireEvent.changeText(input(), draft);
    pressCreate();
    view.rerender(<PodcastPlaylistModal {...props} isSaving />);

    expect(onCreatePlaylist).toHaveBeenNthCalledWith(1, "Commute Practice");
    expect(input().props.value).toBe(draft);
    await act(async () => pendingCreate.resolve(false));
    view.rerender(<PodcastPlaylistModal {...props} />);
    expect(input().props.value).toBe(draft);

    await act(async () => pressCreate());
    expect(onCreatePlaylist).toHaveBeenNthCalledWith(2, "Commute Practice");
    expect(input()).toHaveDisplayValue("");

    const playlist = makePlaylist({
      items: [{ episodeId: 42, addedAt: "2026-04-28T00:00:00.000Z" }],
    });
    view.rerender(<PodcastPlaylistModal {...props} playlists={[playlist]} />);
    expect(
      screen.getByRole("checkbox", { name: "Commute Practice", checked: true }),
    ).toBeVisible();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("offers create only when the caller does not have a selected episode", () => {
    const props = makeProps({
      episodeId: undefined,
      playlists: [makePlaylist()],
    });
    render(<PodcastPlaylistModal {...props} />);

    expect(screen.getByText("Create playlist")).toBeVisible();
    expect(screen.queryByText(/episode will be added/)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^create and add$/i }),
    ).toBeNull();
    fireEvent.changeText(screen.getByLabelText("Playlist name"), "Commute");
    fireEvent.press(screen.getByRole("button", { name: /^create$/i }));
    expect(props.onCreatePlaylist).toHaveBeenCalledWith("Commute");
  });

  it("lets selected playlists remove the episode and unselected playlists add it", () => {
    const onSelectPlaylist = jest.fn();

    render(
      <PodcastPlaylistModal
        {...makeProps({
          episodeId: 42,
          playlists: [
            makePlaylist({
              id: "test",
              name: "Listening Queue",
              items: [{ episodeId: 42, addedAt: "2026-04-28T00:00:00.000Z" }],
            }),
            makePlaylist(),
          ],
          onSelectPlaylist,
        })}
      />,
    );

    expect(screen.getByText("Add to playlist")).toBeTruthy();
    expect(
      screen.queryByText(
        "Choose a playlist, or make a new one for this episode.",
      ),
    ).toBeNull();
    expect(screen.queryByText("Added")).toBeNull();

    const option = screen.getByTestId("playlist-option-test");
    expect(option.props.accessibilityRole).toBe("checkbox");
    expect(option.props.accessibilityState).toMatchObject({
      checked: true,
      disabled: false,
    });
    expect(
      screen.getByTestId(
        "playlist-cover-https://media.test/playlist-cover.jpg",
        {
          includeHiddenElements: true,
        },
      ),
    ).toBeTruthy();

    fireEvent.press(option);
    expect(onSelectPlaylist).toHaveBeenLastCalledWith("test", false);

    fireEvent.press(screen.getByTestId("playlist-option-commute"));
    expect(onSelectPlaylist).toHaveBeenLastCalledWith("commute", true);
  });

  it("keeps short saves spinner-free and shows delayed progress only on the changed playlist", () => {
    jest.useFakeTimers();
    const props = makeProps({
      episodeId: 42,
      playlists: [
        makePlaylist(),
        makePlaylist({ id: "review", name: "Review" }),
      ],
    });
    const view = render(<PodcastPlaylistModal {...props} />);

    fireEvent.press(screen.getByTestId("playlist-option-commute"));
    view.rerender(<PodcastPlaylistModal {...props} isSaving />);

    expect(
      screen.getByTestId("playlist-option-commute").props.accessibilityState
        .busy,
    ).toBe(true);
    expect(
      screen.getByTestId("playlist-option-review").props.accessibilityState
        .busy,
    ).toBe(false);
    fireEvent.press(screen.getByTestId("playlist-option-review"));
    expect(props.onSelectPlaylist).toHaveBeenCalledTimes(1);
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
    expect(screen.queryByText("Adding…")).toBeNull();
    act(() => jest.advanceTimersByTime(100));
    view.rerender(<PodcastPlaylistModal {...props} />);
    act(() => jest.advanceTimersByTime(300));
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeNull();

    fireEvent.press(screen.getByTestId("playlist-option-commute"));
    view.rerender(<PodcastPlaylistModal {...props} isSaving />);
    act(() => jest.advanceTimersByTime(200));
    expect(view.UNSAFE_getAllByType(ActivityIndicator)).toHaveLength(1);
    view.rerender(<PodcastPlaylistModal {...props} />);
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
    expect(
      screen.getByTestId("playlist-option-commute").props.accessibilityState
        .busy,
    ).toBe(false);
  });

  it("drags from both the handle and title, snapping back or dismissing on release", () => {
    const onClose = jest.fn();
    render(
      <PodcastPlaylistModal
        {...makeProps({ onClose, playlists: [makePlaylist()] })}
      />,
    );
    const dragArea = screen.getByTestId("playlist-modal-drag-area");
    expect(
      within(dragArea).getByTestId("playlist-modal-drag-handle"),
    ).toHaveStyle({ minHeight: 44 });
    expect(within(dragArea).getByText("Add to playlist")).toBeTruthy();
    const gesture = dragArea.props.gesture;
    act(() => {
      gesture.__handlers.onStart();
      gesture.__handlers.onUpdate({ translationY: 30 });
      gesture.__handlers.onEnd({ translationY: 30, velocityY: 0 });
      gesture.__handlers.onFinalize();
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      gesture.__handlers.onStart();
      gesture.__handlers.onUpdate({ translationY: 130 });
      gesture.__handlers.onEnd({ translationY: 130, velocityY: 0 });
      gesture.__handlers.onFinalize();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("playlist-modal-backdrop").props.pointerEvents,
    ).toBe("none");
  });

  it.each(["backdrop", "back"])("closes from %s", (action) => {
    const onClose = jest.fn();
    render(<PodcastPlaylistModal {...makeProps({ onClose })} />);
    if (action === "backdrop")
      fireEvent.press(screen.getByTestId("playlist-modal-backdrop"));
    else fireEvent(screen.getByTestId("playlist-modal"), "requestClose");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes from the sheet close action", () => {
    const onClose = jest.fn();

    render(
      <PodcastPlaylistModal
        {...makeProps({
          playlists: [makePlaylist()],
          onClose,
        })}
      />,
    );

    fireEvent.press(screen.getByLabelText("Close playlist chooser"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows every playlist instead of keeping the old alert action limit", () => {
    const playlists = Array.from({ length: 7 }, (_, index) =>
      makePlaylist({
        id: `playlist-${index + 1}`,
        name: `Playlist ${index + 1}`,
      }),
    );

    render(<PodcastPlaylistModal {...makeProps({ playlists })} />);

    expect(screen.getByTestId("playlist-option-playlist-7")).toBeTruthy();
  });

  it("does not render success feedback messages", () => {
    render(
      <PodcastPlaylistModal
        {...makeProps({
          playlists: [makePlaylist()],
          feedbackMessage: "Added to playlist",
          feedbackTone: "success",
        })}
      />,
    );

    expect(screen.queryByText("Added to playlist")).toBeNull();
  });
});
